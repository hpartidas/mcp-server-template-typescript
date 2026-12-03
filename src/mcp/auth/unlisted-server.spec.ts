import {
  build_unlisted_server,
  unlisted_placeholder,
  UnlistedPlaceholderCalledError,
} from './unlisted-server';

interface Registries {
  _registeredTools: Record<string, unknown>;
  _registeredResources: Record<string, unknown>;
  _registeredResourceTemplates: Record<string, unknown>;
  _registeredPrompts: Record<string, unknown>;
}

/**
 * ADR-MCP-0010 A1 / ADR-MCP-0001 A2: the server that answers unlisted
 * requests holds no tool, resource or prompt, so the SDK answers every
 * lookup as not found. The e2e parity checks are in
 * test/mcp/dispatch-scope.e2e.spec.ts.
 */
describe('build_unlisted_server', () => {
  it('holds no tools, resources, templates or prompts', () => {
    const server = build_unlisted_server({} as never) as unknown as Registries;

    expect(Object.keys(server._registeredTools)).toEqual([]);
    expect(Object.keys(server._registeredResources)).toEqual([]);
    expect(Object.keys(server._registeredResourceTemplates)).toEqual([]);
    expect(Object.keys(server._registeredPrompts)).toEqual([]);
  });

  it('has a placeholder callback that throws if it were ever called', () => {
    expect(() => unlisted_placeholder()).toThrow(
      UnlistedPlaceholderCalledError
    );
  });
});
