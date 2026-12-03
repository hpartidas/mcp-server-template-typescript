import { UriTemplate } from '@modelcontextprotocol/server';

import {
  PROMPT_SCOPES,
  RESOURCE_SCOPES,
  TOOL_SCOPES,
  type ResourceEntry,
} from '../tools/tool-scopes';

/**
 * ADR-MCP-0010 A1 MCP-NFR-SEC-0018: the default-deny scope check at
 * dispatch. McpHttpGuard runs it on the verified token's scopes (already
 * write-implies-read expanded) before the SDK sees the request, so it does
 * not depend on what the application server registered or how.
 *
 * Every message gets one of three answers:
 * - `allowed`: its target has an entry in TOOL_SCOPES, RESOURCE_SCOPES or
 *   PROMPT_SCOPES whose scopes the token holds, or its method is in
 *   {@link OPEN_METHODS}. It goes to the application server.
 * - `insufficient`: its target has an entry and the token lacks its scopes.
 *   The guard answers `403 insufficient_scope` with the entry's scopes.
 * - `unlisted`: its target has no entry (an unknown tool, a resource URI no
 *   entry matches, an unknown prompt or completion reference), or its method
 *   is on no list. It goes to the unlisted server (unlisted-server.ts),
 *   which holds nothing, so the SDK answers exactly as it does for an
 *   unknown item and no application handler runs.
 *
 * Targets are read from the body only. The SDK itself checks that the
 * `Mcp-Name` and `Mcp-Method` headers agree with the body.
 *
 * - `tools/call`: `params.name`.
 * - `resources/read`: `params.uri`, which must equal its own
 *   `new URL(uri).href` (the form the SDK looks up); a URI that parses to
 *   anything else (dot segments, `%2e%2e`, case or whitespace changes) is
 *   unlisted. An exact static URI wins, as in the SDK; otherwise the token
 *   must hold the scopes of every template entry the URI matches.
 * - `resources/list`, `resources/templates/list`: every scope any
 *   RESOURCE_SCOPES entry requires.
 * - `prompts/get`: `params.name`.
 * - `completion/complete`: `params.ref`, a `ref/resource` URI or URI
 *   template of an entry (compared as given, as the SDK does), or a
 *   `ref/prompt` name.
 */

export type DispatchDecision =
  | { kind: 'allowed' }
  | { kind: 'insufficient'; required: string[] }
  | { kind: 'unlisted' };

/** Methods that read no app data. */
export const OPEN_METHODS: ReadonlySet<string> = new Set([
  'initialize',
  'notifications/initialized',
  'notifications/cancelled',
  'ping',
  'server/discover',
  'tools/list',
  'prompts/list',
]);

const ALLOWED: DispatchDecision = { kind: 'allowed' };
const UNLISTED: DispatchDecision = { kind: 'unlisted' };

function need(
  scopes: readonly string[],
  required: readonly string[]
): DispatchDecision {
  const granted = new Set(scopes);
  return required.every((scope) => granted.has(scope))
    ? ALLOWED
    : { kind: 'insufficient', required: [...required] };
}

function is_record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function own_string(
  record: Record<string, unknown> | undefined,
  key: string
): string | undefined {
  if (record === undefined || !Object.hasOwn(record, key)) return undefined;
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function resource_entries(): ResourceEntry[] {
  return Object.values(RESOURCE_SCOPES);
}

function normalized(uri: string): string | undefined {
  try {
    return new URL(uri).href;
  } catch {
    return undefined;
  }
}

/** The scopes a resources/read of `uri` needs, or undefined when no entry
 * lists it. */
function scopes_for_uri(uri: string): readonly string[] | undefined {
  if (normalized(uri) !== uri) return undefined;
  const exact = resource_entries().find(
    (entry) => 'uri' in entry && entry.uri === uri
  );
  if (exact !== undefined) return exact.scopes;
  const templates = resource_entries().filter(
    (entry) =>
      'uri_template' in entry &&
      new UriTemplate(entry.uri_template).match(uri) !== null
  );
  if (templates.length === 0) return undefined;
  return [...new Set(templates.flatMap((entry) => entry.scopes))];
}

function entry_for_reference(uri: string): ResourceEntry | undefined {
  return resource_entries().find((entry) =>
    'uri' in entry ? entry.uri === uri : entry.uri_template === uri
  );
}

function all_resource_scopes(): string[] {
  return [...new Set(resource_entries().flatMap((entry) => entry.scopes))];
}

function listed(
  map: Readonly<Record<string, readonly string[]>>,
  name: string | undefined
): readonly string[] | undefined {
  return name !== undefined && Object.hasOwn(map, name) ? map[name] : undefined;
}

function decide_message(
  message: unknown,
  scopes: readonly string[]
): DispatchDecision {
  // A message with no method (a response, or something unparseable) reaches
  // no handler; the SDK rejects it.
  if (!is_record(message)) return ALLOWED;
  const method = own_string(message, 'method');
  if (method === undefined) return ALLOWED;
  if (OPEN_METHODS.has(method)) return ALLOWED;
  const params = is_record(message['params']) ? message['params'] : undefined;
  let required: readonly string[] | undefined;

  switch (method) {
    case 'tools/call':
      required = listed(TOOL_SCOPES, own_string(params, 'name'));
      break;
    case 'resources/read': {
      const uri = own_string(params, 'uri');
      required = uri === undefined ? undefined : scopes_for_uri(uri);
      break;
    }
    case 'resources/list':
    case 'resources/templates/list':
      required = all_resource_scopes();
      break;
    case 'prompts/get':
      required = listed(PROMPT_SCOPES, own_string(params, 'name'));
      break;
    case 'completion/complete': {
      const ref = is_record(params?.['ref']) ? params['ref'] : undefined;
      const type = own_string(ref, 'type');
      if (type === 'ref/resource') {
        const uri = own_string(ref, 'uri');
        required =
          uri === undefined ? undefined : entry_for_reference(uri)?.scopes;
      } else if (type === 'ref/prompt') {
        required = listed(PROMPT_SCOPES, own_string(ref, 'name'));
      }
      break;
    }
    default:
      required = undefined;
  }
  return required === undefined ? UNLISTED : need(scopes, required);
}

function parse_body(body: unknown): unknown {
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    try {
      return JSON.parse(body.toString()) as unknown;
    } catch {
      return undefined;
    }
  }
  return body;
}

/**
 * Decide where a POST /mcp body goes. In a batch, any `insufficient`
 * message makes the batch `insufficient` (with every missing scope);
 * otherwise any `unlisted` message sends the whole batch to the unlisted
 * server (ADR-MCP-0001 A2).
 */
export function decide_dispatch(
  body: unknown,
  scopes: readonly string[]
): DispatchDecision {
  const parsed = parse_body(body);
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  const required = new Set<string>();
  let insufficient = false;
  let unlisted = false;
  for (const message of messages) {
    const decision = decide_message(message, scopes);
    if (decision.kind === 'insufficient') {
      insufficient = true;
      for (const scope of decision.required) required.add(scope);
    } else if (decision.kind === 'unlisted') {
      unlisted = true;
    }
  }
  if (insufficient) return { kind: 'insufficient', required: [...required] };
  return unlisted ? UNLISTED : ALLOWED;
}
