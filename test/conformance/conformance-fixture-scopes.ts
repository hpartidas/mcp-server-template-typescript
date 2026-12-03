import type * as ToolScopesModule from '@/mcp/tools/tool-scopes';

/**
 * Scope entries for the conformance-suite-only fixture primitives
 * (test/conformance/conformance-fixtures.ts). These exist only so the
 * official MCP conformance suite (@modelcontextprotocol/conformance) has
 * the reference "everything" server's fixture tools/resources/prompts to
 * exercise — the names and shapes it hardcodes into its scenarios (printed
 * by `conformance server --scenario <name>` as "Server Implementation
 * Requirements"). Production never sees these: src/mcp/tools/tool-scopes.ts
 * carries none of them (test/conformance/fixture-isolation.spec.ts proves
 * it), and test/conformance/fixture-server.ts — the only thing that merges
 * them in, via a require-cache patch, never a source change — is outside
 * tsconfig.build.json's compiled tree, so dist/main.js cannot load it.
 */
export const CONFORMANCE_TOOL_SCOPES = {
  test_simple_text: ['conformance:read'],
  test_image_content: ['conformance:read'],
  test_audio_content: ['conformance:read'],
  test_embedded_resource: ['conformance:read'],
  test_multiple_content_types: ['conformance:read'],
  test_error_handling: ['conformance:read'],
  test_tool_with_progress: ['conformance:read'],
} as const;

export const CONFORMANCE_RESOURCE_SCOPES = {
  'test-static-text': {
    uri: 'test://static-text',
    scopes: ['conformance:read'],
  },
  'test-static-binary': {
    uri: 'test://static-binary',
    scopes: ['conformance:read'],
  },
  'test-template': {
    uri_template: 'test://template/{id}/data',
    scopes: ['conformance:read'],
  },
} as const;

export const CONFORMANCE_PROMPT_SCOPES = {
  test_simple_prompt: [],
  test_prompt_with_arguments: [],
  test_prompt_with_embedded_resource: [],
  test_prompt_with_image: [],
} as const;

/** The production module with the conformance fixture entries added, and
 * DECLARED_SCOPES rebuilt with the production derivation —
 * src/mcp/tools/tool-scopes.ts's own inline dedup, reproduced here rather
 * than imported: that file exposes no reusable function, only the computed
 * constant, so this mirrors its exact formula instead of changing
 * production source to serve a test-only merge. */
export function with_conformance_fixture_scopes(
  actual: typeof ToolScopesModule
): typeof ToolScopesModule {
  const TOOL_SCOPES = { ...actual.TOOL_SCOPES, ...CONFORMANCE_TOOL_SCOPES };
  const RESOURCE_SCOPES = {
    ...actual.RESOURCE_SCOPES,
    ...CONFORMANCE_RESOURCE_SCOPES,
  };
  const PROMPT_SCOPES = {
    ...actual.PROMPT_SCOPES,
    ...CONFORMANCE_PROMPT_SCOPES,
  };
  const DECLARED_SCOPES: readonly string[] = [
    ...new Set<string>([
      ...Object.values(TOOL_SCOPES).flat(),
      ...Object.values(RESOURCE_SCOPES).flatMap((entry) => entry.scopes),
      ...Object.values(PROMPT_SCOPES).flat(),
    ]),
  ];
  return {
    ...actual,
    TOOL_SCOPES,
    RESOURCE_SCOPES,
    PROMPT_SCOPES,
    DECLARED_SCOPES,
  };
}
