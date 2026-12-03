/**
 * ADR-MCP-0011 Decision: "No line contains ... any header except an
 * allowlist (`user-agent`, `mcp-method`, `mcp-name`,
 * `mcp-protocol-version`)." pino-http binds the serialized request to every
 * line written while serving it (call.start, call.end, mcp.request,
 * "request completed"), so this serializer is the one place that decides
 * what of the request reaches a log line: the method, the URL path without
 * its query string, and the allowlisted headers, each with a bounded value.
 * Everything else, credentials included, is dropped by construction rather
 * than redacted by name.
 */

export const LOGGED_HEADERS = [
  'user-agent',
  'mcp-method',
  'mcp-name',
  'mcp-protocol-version',
] as const;

// A logged header value: at most 256 characters of printable ASCII,
// spaces allowed (a user-agent has them).
const SAFE_HEADER_VALUE = /^[\x20-\x7e]{1,256}$/;

// A logged name (`mcp_name`, `request_id`): at most 128 characters of
// printable ASCII, no spaces.
const SAFE_NAME = /^[\x21-\x7e]{1,128}$/;

/** `value` when it is a safe logged name, else `undefined`. */
export function safe_log_name(value: string | undefined): string | undefined {
  return value !== undefined && SAFE_NAME.test(value) ? value : undefined;
}

export interface LoggedRequest {
  method?: string;
  url?: string;
  headers: Record<string, string>;
}

interface SerializableRequest {
  method?: unknown;
  url?: unknown;
  headers?: unknown;
}

function first_value(value: unknown): unknown {
  return Array.isArray(value) ? (value as unknown[])[0] : value;
}

/** The URL path, without the query string or fragment. */
function path_only(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

/** pino `serializers.req`: see the module comment. */
export function serialize_request(req: SerializableRequest): LoggedRequest {
  const out: LoggedRequest = { headers: {} };
  if (typeof req.method === 'string') out.method = req.method;
  if (typeof req.url === 'string') out.url = path_only(req.url);
  const headers =
    typeof req.headers === 'object' && req.headers !== null
      ? (req.headers as Record<string, unknown>)
      : {};
  for (const name of LOGGED_HEADERS) {
    const value = first_value(headers[name]);
    if (typeof value === 'string' && SAFE_HEADER_VALUE.test(value)) {
      out.headers[name] = value;
    }
  }
  return out;
}

interface SerializableResponse {
  statusCode?: unknown;
  raw?: { statusCode?: unknown };
}

/** pino `serializers.res`: the status code only. pino's default reads it
 * before the headers are sent and writes `null`; the raw response holds
 * the real one by the time "request completed" is written. */
export function serialize_response(res: SerializableResponse): {
  statusCode: number | null;
} {
  const code = res.raw?.statusCode ?? res.statusCode;
  return { statusCode: typeof code === 'number' ? code : null };
}
