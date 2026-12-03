import type { McpServer } from '@modelcontextprotocol/server';

import { McpServerFactory } from './mcp-server.factory';
import {
  assert_server_scopes,
  ScopeRegistrationError,
} from './scope-registration';
import {
  DECLARED_SCOPES,
  PROMPT_SCOPES,
  RESOURCE_SCOPES,
  TOOL_SCOPES,
} from './tools/tool-scopes';

/**
 * ADR-MCP-0010 A1 MCP-NFR-SEC-0018 (defense in depth): the server the real
 * factory builds, against the real scope maps.
 */
interface Registries {
  _registeredTools: Record<string, { scopeChallenge?: unknown }>;
  _registeredResources: Record<string, { name: string }>;
  _registeredResourceTemplates: Record<string, unknown>;
  _registeredPrompts: Record<string, unknown>;
}

function internals(server: McpServer): Registries {
  return server as unknown as Registries;
}

function raw(server: McpServer): Record<string, unknown> {
  return server as unknown as Record<string, unknown>;
}

function real_server(): McpServer {
  return new McpServerFactory(
    {} as never,
    {} as never,
    {} as never,
    {} as never
  ).create({} as never);
}

describe('The real factory [MCP-FR-0008] [MCP-NFR-SEC-0018]', () => {
  it('create returns a server whose registered tools and resources equal the scope maps', () => {
    const server = real_server();

    expect(Object.keys(internals(server)._registeredTools).sort()).toEqual(
      Object.keys(TOOL_SCOPES).sort()
    );
    const resources = [
      ...Object.values(internals(server)._registeredResources).map(
        (r) => r.name
      ),
      ...Object.keys(internals(server)._registeredResourceTemplates),
    ];
    expect(resources.sort()).toEqual(Object.keys(RESOURCE_SCOPES).sort());
    expect(() => assert_server_scopes(server)).not.toThrow();
  });

  it('each registered challenge asks for exactly its own entry, and nothing else satisfies it', () => {
    const server = real_server();
    const other_scopes = [...DECLARED_SCOPES, '*', 'admin', 'admin:write'];
    for (const [name, tool] of Object.entries(
      internals(server)._registeredTools
    )) {
      const challenge = tool.scopeChallenge as (c: unknown) => unknown;
      const own: string[] = [...TOOL_SCOPES[name as keyof typeof TOOL_SCOPES]];
      expect(
        challenge({ authInfo: { token: 't', clientId: 'svc', scopes: [] } })
      ).toEqual({ scopes: own });
      expect(
        challenge({
          authInfo: {
            token: 't',
            clientId: 'svc',
            scopes: other_scopes.filter((s) => !own.includes(s)),
          },
          request: { params: { arguments: { dry: true } } },
        })
      ).toEqual({ scopes: own });
    }
  });

  it('registration after create returns throws (the server is sealed) [r6 F1 create-path]', () => {
    const server = real_server();
    for (const method of [
      'registerTool',
      'registerResource',
      'registerPrompt',
      'tool',
      'resource',
      'prompt',
    ]) {
      expect(() => (raw(server)[method] as () => void)()).toThrow(
        ScopeRegistrationError
      );
    }
  });
});

it('registers exactly the prompts PROMPT_SCOPES lists', () => {
  expect(
    Object.keys(internals(real_server())._registeredPrompts).sort()
  ).toEqual(Object.keys(PROMPT_SCOPES).sort());
});
