/**
 * The scope policy: what each tool, resource and prompt requires
 * (ADR-MCP-0010 MCP-FR-0008), by the name it registers under.
 *
 * The primary control is the dispatch check (src/mcp/auth/dispatch-scope.ts,
 * run by McpHttpGuard on the verified token before the SDK sees the
 * request). It reads these maps directly: a `tools/call` for a name not in
 * TOOL_SCOPES, a `resources/read` for a URI no RESOURCE_SCOPES entry
 * matches, a `prompts/get` for a name not in PROMPT_SCOPES, or a completion
 * for an unlisted reference never reaches the application server, whatever
 * it has registered; a listed one without its scopes gets 403.
 *
 * Defense in depth: tools, resources and prompts register only through
 * ScopedRegistrar (src/mcp/scope-registration.ts), which builds each scope
 * challenge from these entries, and `McpServerFactory.create` checks that
 * the registered set equals these maps. Every scope here must match the
 * scope grammar (ADR-MCP-0010 A1 MCP-NFR-SEC-0018).
 *
 * Adding a tool, resource or prompt: add its entry here in the same change,
 * or it is unreachable and the server does not start.
 */
type ScopeList = readonly [string, ...string[]];

export interface StaticResourceEntry {
  readonly uri: string;
  readonly scopes: ScopeList;
}

export interface TemplateResourceEntry {
  readonly uri_template: string;
  readonly scopes: ScopeList;
}

export type ResourceEntry = StaticResourceEntry | TemplateResourceEntry;

export const TOOL_SCOPES = {
  'widgets.get': ['widgets:read'],
  'widgets.delete': ['widgets:write'],
  'upstream.lookup': ['upstream:read'],
} as const satisfies Record<string, ScopeList>;

export const RESOURCE_SCOPES = {
  'widgets-summary': { uri: 'widgets://summary', scopes: ['widgets:read'] },
} as const satisfies Record<string, ResourceEntry>;

/** Prompts callable at all. An empty list means the prompt needs no scope
 * (the template's one prompt is static text and reads no data); a prompt
 * not listed here is refused. */
export const PROMPT_SCOPES = {
  'widgets.explain': [],
} as const satisfies Record<string, readonly string[]>;

/**
 * Every scope any tool, resource or prompt requires, deduplicated, in the
 * order the entries above list them. The Protected Resource Metadata
 * document advertises it as `scopes_supported` (ADR-MCP-0009 MCP-FR-0005),
 * and the startup check validates it against the grammar.
 */
export const DECLARED_SCOPES: readonly string[] = [
  ...new Set<string>([
    ...Object.values(TOOL_SCOPES).flat(),
    ...Object.values(RESOURCE_SCOPES).flatMap((entry) => entry.scopes),
    ...Object.values(PROMPT_SCOPES).flat(),
  ]),
];
