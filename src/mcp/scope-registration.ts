import {
  requireScopes,
  ResourceTemplate,
  type CacheHint,
  type Icon,
  type ListResourcesCallback,
  type McpServer,
  type PromptCallback,
  type ReadResourceCallback,
  type ReadResourceTemplateCallback,
  type ResourceMetadata,
  type ScopeChallengeHandler,
  type StandardSchemaWithJSON,
  type ToolAnnotations,
  type ToolCallback,
} from '@modelcontextprotocol/server';

import {
  PROMPT_SCOPES,
  RESOURCE_SCOPES,
  TOOL_SCOPES,
  type ResourceEntry,
} from './tools/tool-scopes';

/**
 * ADR-MCP-0010 A1 MCP-NFR-SEC-0018, defense in depth. The primary scope
 * control is the dispatch check in McpHttpGuard (src/mcp/auth/
 * dispatch-scope.ts), which refuses a request before the SDK runs any
 * handler. This module keeps the registered server in line with the same
 * maps, so a server that would disagree with the policy never starts:
 *
 * - {@link ScopedRegistrar} builds every scope challenge itself from the
 *   item's entry in TOOL_SCOPES, RESOURCE_SCOPES or PROMPT_SCOPES, takes a
 *   resource's URI or URI template from its entry, refuses a definition
 *   that brings its own `scopeChallenge`, returns no SDK handle, and wraps a
 *   template's `list` callback with the entry's scope check. It refuses
 *   template completion callbacks, which the SDK calls with no caller.
 * - {@link ScopedRegistrar.seal} replaces the registration methods on the
 *   server instance with ones that throw. A call through the prototype or
 *   the low-level `server.server.setRequestHandler` is not stopped here; the
 *   dispatch check makes anything registered that way unreachable.
 * - {@link assert_server_scopes} checks the server `create` built: every
 *   registered tool, resource (static ones by URI) and prompt came through
 *   the registrar with the challenge and list callback it built, and the
 *   registered set equals the maps both ways.
 *
 * Direct `registerTool`/`registerResource`/`registerPrompt`/`tool`/
 * `resource`/`prompt` calls are banned outside this file by an ESLint rule
 * (eslint.config.mjs).
 */

/** Thrown when registration breaks the scope rule (ADR-MCP-0010
 * MCP-FR-0008). The request, or startup, fails. */
export class ScopeRegistrationError extends Error {
  constructor(message: string) {
    super(`${message} (ADR-MCP-0010 MCP-FR-0008).`);
    this.name = 'ScopeRegistrationError';
  }
}

export type ToolName = keyof typeof TOOL_SCOPES;
export type ResourceName = keyof typeof RESOURCE_SCOPES;
export type PromptName = keyof typeof PROMPT_SCOPES;

/** A tool's definition, without a scope challenge: the registrar adds it. */
export interface ToolDefinition<
  OutputArgs extends StandardSchemaWithJSON,
  InputArgs extends StandardSchemaWithJSON | undefined,
> {
  title?: string;
  description?: string;
  inputSchema?: InputArgs;
  outputSchema?: OutputArgs;
  annotations?: ToolAnnotations;
  icons?: Icon[];
  _meta?: Record<string, unknown>;
  scopeChallenge?: never;
}

/** A resource's definition, without a scope challenge. */
export type ResourceDefinition = ResourceMetadata & {
  cacheHint?: CacheHint;
  scopeChallenge?: never;
};

/** A resource template's list callback. The URI template comes from the
 * RESOURCE_SCOPES entry. A template cannot have completion callbacks: the
 * SDK calls a completer with no caller, so it could not apply the owner
 * filter (ADR-MCP-0010 MCP-NFR-SEC-0008), and the registrar refuses one. */
export interface ResourceTemplateParts {
  list: ListResourcesCallback | undefined;
  complete?: never;
}

/** A prompt's definition. Its scope comes from PROMPT_SCOPES. */
export interface PromptDefinition<Args extends StandardSchemaWithJSON> {
  title?: string;
  description?: string;
  argsSchema?: Args;
  icons?: Icon[];
  _meta?: Record<string, unknown>;
  scopeChallenge?: never;
}

interface RecordedResource {
  name: string;
  challenge: ScopeChallengeHandler;
  list: ListResourcesCallback | undefined;
}

interface Manifest {
  tools: Map<string, ScopeChallengeHandler>;
  // Static resources by URI (the SDK's own key), templates by name.
  static_resources: Map<string, RecordedResource>;
  templates: Map<string, RecordedResource>;
  prompts: Map<string, ScopeChallengeHandler | undefined>;
}

// Module-private: the registrar's record of what it registered on each
// server. assert_server_scopes compares the live server with it.
const MANIFESTS = new WeakMap<McpServer, Manifest>();

const RAW_REGISTRATION_METHODS = [
  'registerTool',
  'registerResource',
  'registerPrompt',
  'tool',
  'resource',
  'prompt',
] as const;

function refuse_scope_challenge(
  kind: string,
  name: string,
  definition: object
): void {
  if (Object.hasOwn(definition, 'scopeChallenge')) {
    throw new ScopeRegistrationError(
      `${kind} "${name}" was given its own scopeChallenge; the registrar builds it`
    );
  }
}

type ScopeList = readonly [string, ...string[]];

function tool_entry(name: string): ScopeList {
  if (!Object.hasOwn(TOOL_SCOPES, name)) {
    throw new ScopeRegistrationError(`tool "${name}" has no scope entry`);
  }
  return TOOL_SCOPES[name as ToolName];
}

function resource_entry(name: string): ResourceEntry {
  if (!Object.hasOwn(RESOURCE_SCOPES, name)) {
    throw new ScopeRegistrationError(`resource "${name}" has no scope entry`);
  }
  return RESOURCE_SCOPES[name as ResourceName];
}

function prompt_entry(name: string): readonly string[] {
  if (!Object.hasOwn(PROMPT_SCOPES, name)) {
    throw new ScopeRegistrationError(`prompt "${name}" has no scope entry`);
  }
  return PROMPT_SCOPES[name as PromptName];
}

function holds_every(
  scopes: readonly string[] | undefined,
  entry: readonly string[]
): boolean {
  if (scopes === undefined) return false;
  const granted = new Set(scopes);
  return entry.every((scope) => granted.has(scope));
}

export class ScopedRegistrar {
  readonly #server: McpServer;
  readonly #manifest: Manifest = {
    tools: new Map(),
    static_resources: new Map(),
    templates: new Map(),
    prompts: new Map(),
  };
  #sealed = false;

  constructor(server: McpServer) {
    this.#server = server;
    MANIFESTS.set(server, this.#manifest);
  }

  #assert_open(kind: string, name: string): void {
    if (this.#sealed) {
      throw new ScopeRegistrationError(
        `${kind} "${name}" registered after the server was sealed`
      );
    }
  }

  register_tool<
    OutputArgs extends StandardSchemaWithJSON,
    InputArgs extends StandardSchemaWithJSON | undefined = undefined,
  >(
    name: ToolName,
    definition: ToolDefinition<OutputArgs, InputArgs>,
    handler: ToolCallback<InputArgs>
  ): void {
    this.#assert_open('tool', name);
    refuse_scope_challenge('tool', name, definition);
    const challenge = requireScopes(...tool_entry(name));
    this.#server.registerTool(
      name,
      { ...definition, scopeChallenge: challenge },
      handler
    );
    this.#manifest.tools.set(
      name,
      required_challenge(
        'tool',
        name,
        live_entry(this.#server, '_registeredTools', name)
      )
    );
  }

  /** A static resource; its URI is the one in its RESOURCE_SCOPES entry. */
  register_resource(
    name: ResourceName,
    definition: ResourceDefinition,
    read: ReadResourceCallback
  ): void {
    this.#assert_open('resource', name);
    refuse_scope_challenge('resource', name, definition);
    const entry = resource_entry(name);
    if (!('uri' in entry)) {
      throw new ScopeRegistrationError(
        `resource "${name}" is a template in RESOURCE_SCOPES; register it as one`
      );
    }
    const challenge = requireScopes(...entry.scopes);
    this.#server.registerResource(
      name,
      entry.uri,
      { ...definition, scopeChallenge: challenge },
      read
    );
    const live = live_entry(this.#server, '_registeredResources', entry.uri);
    this.#manifest.static_resources.set(entry.uri, {
      name,
      challenge: required_challenge('resource', name, live),
      list: undefined,
    });
  }

  /** A resource template; its URI template is the one in its entry. */
  register_resource_template(
    name: ResourceName,
    template: ResourceTemplateParts,
    definition: ResourceDefinition,
    read: ReadResourceTemplateCallback
  ): void {
    this.#assert_open('resource', name);
    refuse_scope_challenge('resource', name, definition);
    if (Object.hasOwn(template, 'complete')) {
      throw new ScopeRegistrationError(
        `resource "${name}" was given completion callbacks; the SDK calls them with no caller, so they cannot filter by owner`
      );
    }
    const entry = resource_entry(name);
    if (!('uri_template' in entry)) {
      throw new ScopeRegistrationError(
        `resource "${name}" is static in RESOURCE_SCOPES; register it as one`
      );
    }
    const scopes = entry.scopes;
    const challenge = requireScopes(...scopes);
    const list = template.list;
    // resources/list runs every template's list callback with no scope
    // challenge (SDK 2.2.0), so the registrar applies the entry itself: a
    // caller without it gets no entries from this template.
    const guarded_list: ListResourcesCallback | undefined =
      list === undefined
        ? undefined
        : (ctx) =>
            Promise.resolve(
              holds_every(ctx.http?.authInfo?.scopes, scopes)
                ? list(ctx)
                : { resources: [] }
            );
    this.#server.registerResource(
      name,
      new ResourceTemplate(entry.uri_template, { list: guarded_list }),
      { ...definition, scopeChallenge: challenge },
      read
    );
    const live = live_entry(this.#server, '_registeredResourceTemplates', name);
    const live_list = live.resourceTemplate?.listCallback;
    if (
      guarded_list === undefined
        ? live_list !== undefined
        : typeof live_list !== 'function'
    ) {
      throw new ScopeRegistrationError(
        `resource "${name}" list callback was dropped or added during registration`
      );
    }
    this.#manifest.templates.set(name, {
      name,
      challenge: required_challenge('resource', name, live),
      list: live_list as ListResourcesCallback | undefined,
    });
  }

  register_prompt<Args extends StandardSchemaWithJSON>(
    name: PromptName,
    definition: PromptDefinition<Args>,
    handler: PromptCallback<Args>
  ): void {
    this.#assert_open('prompt', name);
    refuse_scope_challenge('prompt', name, definition);
    const scopes = prompt_entry(name);
    const [first, ...rest] = scopes;
    const challenge =
      first === undefined ? undefined : requireScopes(first, ...rest);
    this.#server.registerPrompt(
      name,
      challenge === undefined
        ? definition
        : { ...definition, scopeChallenge: challenge },
      handler
    );
    this.#manifest.prompts.set(
      name,
      live_challenge(
        'prompt',
        name,
        live_entry(this.#server, '_registeredPrompts', name),
        challenge !== undefined
      )
    );
  }

  /** Close registration: the registrar and the registration methods on the
   * server instance throw from now on. */
  seal(): void {
    this.#sealed = true;
    const refuse = (): never => {
      throw new ScopeRegistrationError(
        'registration attempted after the server was sealed'
      );
    };
    for (const method of RAW_REGISTRATION_METHODS) {
      Object.defineProperty(this.#server, method, {
        value: refuse,
        writable: false,
        configurable: false,
      });
    }
  }
}

interface RegisteredEntry {
  name?: unknown;
  scopeChallenge?: unknown;
  resourceTemplate?: { listCallback?: unknown };
}

interface SdkRegistries {
  _registeredTools: unknown;
  _registeredResources: unknown;
  _registeredResourceTemplates: unknown;
  _registeredPrompts: unknown;
}

function registry(
  server: McpServer,
  key: keyof SdkRegistries
): Record<string, RegisteredEntry> {
  const value = (server as unknown as SdkRegistries)[key];
  if (typeof value !== 'object' || value === null) {
    throw new ScopeRegistrationError(
      `cannot read the server's ${key}; the SDK's registry layout changed`
    );
  }
  return value as Record<string, RegisteredEntry>;
}

/** The SDK's entry for what was just registered. The app-callback guard
 * (ADR-MCP-0011 A1) wraps the scope challenge and the template list
 * callback on the way in, so the manifest records the values the SDK
 * holds, and assert_server_scopes then detects any later replacement. */
function live_entry(
  server: McpServer,
  key: keyof SdkRegistries,
  id: string
): RegisteredEntry {
  const entry = registry(server, key)[id];
  if (entry === undefined) {
    throw new ScopeRegistrationError(
      `"${id}" is missing from the server's ${key} after registration`
    );
  }
  return entry;
}

/** The live scope challenge: a function when one was set, else none.
 * Fails closed when registration dropped or added one. */
function live_challenge(
  kind: string,
  name: string,
  entry: RegisteredEntry,
  expected: boolean
): ScopeChallengeHandler | undefined {
  const challenge = entry.scopeChallenge;
  if (expected ? typeof challenge !== 'function' : challenge !== undefined) {
    throw new ScopeRegistrationError(
      `${kind} "${name}" scope challenge was dropped or added during registration`
    );
  }
  return challenge as ScopeChallengeHandler | undefined;
}

/** live_challenge for an entry that must carry a challenge. */
function required_challenge(
  kind: string,
  name: string,
  entry: RegisteredEntry
): ScopeChallengeHandler {
  return live_challenge(kind, name, entry, true) as ScopeChallengeHandler;
}

function same_names(
  kind: string,
  registered: Iterable<string>,
  entries: Readonly<Record<string, unknown>>
): void {
  const names = new Set(registered);
  for (const name of Object.keys(entries)) {
    if (!names.has(name)) {
      throw new ScopeRegistrationError(
        `scope entry "${name}" belongs to no registered ${kind}`
      );
    }
  }
}

function assert_recorded(
  kind: string,
  key: string,
  recorded: RecordedResource | undefined,
  live: RegisteredEntry
): void {
  if (
    recorded === undefined ||
    live.scopeChallenge !== recorded.challenge ||
    live.resourceTemplate?.listCallback !== recorded.list ||
    (live.name !== undefined && live.name !== recorded.name)
  ) {
    throw new ScopeRegistrationError(
      `${kind} "${key}" was not registered through the registrar, or its scope challenge or list callback was replaced`
    );
  }
}

/**
 * Check the live server `create` built. `McpServerFactory.create` calls it
 * for every server, so startup (which builds one) and every request fail on
 * a violation.
 */
export function assert_server_scopes(server: McpServer): void {
  const manifest = MANIFESTS.get(server);
  if (manifest === undefined) {
    throw new ScopeRegistrationError(
      'server was not built through the ScopedRegistrar'
    );
  }

  const live_tools = Object.entries(registry(server, '_registeredTools'));
  for (const [name, tool] of live_tools) {
    const recorded = manifest.tools.get(name);
    if (recorded === undefined || tool.scopeChallenge !== recorded) {
      throw new ScopeRegistrationError(
        `tool "${name}" was not registered through the registrar, or its scope challenge was replaced`
      );
    }
  }
  same_names(
    'tool',
    live_tools.map(([name]) => name),
    TOOL_SCOPES
  );

  const names: string[] = [];
  for (const [uri, resource] of Object.entries(
    registry(server, '_registeredResources')
  )) {
    const recorded = manifest.static_resources.get(uri);
    assert_recorded('resource', uri, recorded, resource);
    names.push((recorded as RecordedResource).name);
  }
  for (const [name, template] of Object.entries(
    registry(server, '_registeredResourceTemplates')
  )) {
    assert_recorded('resource template', name, manifest.templates.get(name), {
      ...template,
      name,
    });
    names.push(name);
  }
  same_names('resource', names, RESOURCE_SCOPES);

  const live_prompts = Object.entries(registry(server, '_registeredPrompts'));
  for (const [name, prompt] of live_prompts) {
    if (
      !manifest.prompts.has(name) ||
      prompt.scopeChallenge !== manifest.prompts.get(name)
    ) {
      throw new ScopeRegistrationError(
        `prompt "${name}" was not registered through the registrar, or its scope challenge was replaced`
      );
    }
  }
  same_names(
    'prompt',
    live_prompts.map(([name]) => name),
    PROMPT_SCOPES
  );
}
