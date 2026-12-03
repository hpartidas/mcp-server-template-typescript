import type * as ToolScopesModule from './tools/tool-scopes';
import {
  McpServer,
  requireScopes,
  ResourceTemplate,
} from '@modelcontextprotocol/server';

// The maps as shipped, plus one template entry so the template paths can be
// tested. The real maps (no template) are covered in
// mcp-server.factory.scopes.spec.ts.
jest.mock('./tools/tool-scopes', () => {
  const actual = jest.requireActual<typeof ToolScopesModule>(
    './tools/tool-scopes'
  );
  return {
    ...actual,
    RESOURCE_SCOPES: {
      ...actual.RESOURCE_SCOPES,
      'widgets-list': {
        uri_template: 'widgets://w/{id}',
        scopes: ['widgets:read'],
      },
    },
    PROMPT_SCOPES: {
      ...actual.PROMPT_SCOPES,
      'widgets.secret': ['widgets:read'],
    },
  };
});

import { z } from 'zod';

import { SCOPE_GRAMMAR } from './auth/scope-grammar';
import {
  assert_server_scopes,
  ScopedRegistrar,
  ScopeRegistrationError,
} from './scope-registration';
import {
  DECLARED_SCOPES,
  PROMPT_SCOPES,
  RESOURCE_SCOPES,
  TOOL_SCOPES,
} from './tools/tool-scopes';

/**
 * ADR-MCP-0010 MCP-FR-0008 / MCP-NFR-SEC-0009 / A1 MCP-NFR-SEC-0018: tools
 * and resources reach the server only through ScopedRegistrar, which builds
 * each scope challenge from TOOL_SCOPES / RESOURCE_SCOPES; the live server
 * `create` returns is checked against those maps both ways. The reviewer
 * probes of rounds 5 and 6 are the regression cases below.
 */
type Mutable = Record<string, unknown>;

interface Registries {
  _registeredTools: Record<string, { scopeChallenge?: unknown }>;
  _registeredResources: Record<string, { name: string }>;
  _registeredResourceTemplates: Record<
    string,
    {
      scopeChallenge?: unknown;
      resourceTemplate: { listCallback?: (ctx: unknown) => unknown };
    }
  >;
  _registeredPrompts: Record<string, unknown>;
}

function internals(server: McpServer): Registries {
  return server as unknown as Registries;
}

function new_server(): McpServer {
  return new McpServer({ name: 't', version: '0' });
}

const TOOL_DEFINITION = {
  title: 'x',
  description: 'x',
  inputSchema: z.object({}),
};

/** A server with every entry registered through the registrar, and the
 * extra step `between` run before sealing. */
function built(
  between?: (server: McpServer, r: ScopedRegistrar) => void
): McpServer {
  const server = new_server();
  const registrar = new ScopedRegistrar(server);
  for (const name of Object.keys(TOOL_SCOPES) as (keyof typeof TOOL_SCOPES)[]) {
    registrar.register_tool(name, TOOL_DEFINITION, () => ({ content: [] }));
  }
  registrar.register_resource('widgets-summary', {}, () => ({ contents: [] }));
  registrar.register_resource_template(
    'widgets-list' as never,
    { list: () => ({ resources: [] }) },
    {},
    () => ({ contents: [] })
  );
  for (const name of Object.keys(
    PROMPT_SCOPES
  ) as (keyof typeof PROMPT_SCOPES)[]) {
    registrar.register_prompt(name, {}, () => ({ messages: [] }));
  }
  between?.(server, registrar);
  registrar.seal();
  return server;
}

function raw(server: McpServer): Mutable {
  return server as unknown as Mutable;
}

describe('ScopedRegistrar and the live-server scope check [MCP-FR-0008] [MCP-NFR-SEC-0018]', () => {
  describe('the registrar builds every challenge itself', () => {
    it.each([
      [
        'also accepts admin:write (r6 conformance probe)',
        (ctx: { authInfo?: { scopes: string[] } }) =>
          ctx.authInfo?.scopes.includes('admin:write') === true
            ? undefined
            : { scopes: ['widgets:read'] },
      ],
      [
        'accepts clientId svc (r6 conformance probe)',
        (ctx: { authInfo?: { clientId: string } }) =>
          ctx.authInfo?.clientId === 'svc'
            ? undefined
            : { scopes: ['widgets:read'] },
      ],
      ['accepts * (r6 conformance probe)', requireScopes('*')],
      [
        'depends on the request arguments (r6 F2 dyn-request)',
        (ctx: { request?: { params?: { arguments?: { dry?: boolean } } } }) =>
          ctx.request?.params?.arguments?.dry === true
            ? undefined
            : { scopes: ['widgets:read'] },
      ],
      [
        'asks only when scopes are empty (r6 F2 dyn-empty)',
        (ctx: { authInfo?: { scopes: string[] } }) =>
          ctx.authInfo?.scopes.length === 0
            ? { scopes: ['widgets:read'] }
            : undefined,
      ],
      [
        'asks only when the token is empty (r6 F2 dyn-token)',
        (ctx: { authInfo?: { token: string } }) =>
          ctx.authInfo?.token === '' ? { scopes: ['widgets:read'] } : undefined,
      ],
    ])(
      'refuses a tool definition that carries its own challenge that %s',
      (_label, challenge) => {
        const registrar = new ScopedRegistrar(new_server());
        const definition = {
          ...TOOL_DEFINITION,
          scopeChallenge: challenge,
        } as unknown as typeof TOOL_DEFINITION;

        expect(() =>
          registrar.register_tool('widgets.get', definition, () => ({
            content: [],
          }))
        ).toThrow(/was given its own scopeChallenge/);
      }
    );

    it('refuses a resource or prompt definition that carries a challenge', () => {
      const registrar = new ScopedRegistrar(new_server());
      const with_challenge = {
        scopeChallenge: requireScopes('widgets:read'),
      } as never;

      expect(() =>
        registrar.register_resource('widgets-summary', with_challenge, () => ({
          contents: [],
        }))
      ).toThrow(ScopeRegistrationError);
      expect(() =>
        registrar.register_resource_template(
          'widgets-list' as never,
          { list: undefined },
          with_challenge,
          () => ({ contents: [] })
        )
      ).toThrow(ScopeRegistrationError);
      expect(() =>
        registrar.register_prompt('widgets.explain', with_challenge, () => ({
          messages: [],
        }))
      ).toThrow(ScopeRegistrationError);
    });

    it('refuses a tool or resource name with no entry', () => {
      const registrar = new ScopedRegistrar(new_server());

      expect(() =>
        registrar.register_tool(
          'admin.reset' as never,
          TOOL_DEFINITION,
          () => ({ content: [] })
        )
      ).toThrow(/has no scope entry/);
      expect(() =>
        registrar.register_resource('secrets' as never, {}, () => ({
          contents: [],
        }))
      ).toThrow(/has no scope entry/);
    });

    it('returns no SDK handle, so update/remove never leave the registrar [r6 F1 handle-update]', () => {
      const registrar = new ScopedRegistrar(new_server());
      const returned: unknown = registrar.register_tool(
        'widgets.get',
        TOOL_DEFINITION,
        () => ({ content: [] })
      );

      expect(returned).toBeUndefined();
    });

    it('refuses registration through the registrar after seal', () => {
      const registrar = new ScopedRegistrar(new_server());
      registrar.seal();

      expect(() =>
        registrar.register_tool('widgets.get', TOOL_DEFINITION, () => ({
          content: [],
        }))
      ).toThrow(/after the server was sealed/);
    });
  });

  describe('the live-server check', () => {
    it('passes for a server built only through the registrar', () => {
      expect(() => assert_server_scopes(built())).not.toThrow();
    });

    it('fails for a tool registered on the server directly, before sealing [r5 F1, r6 F1 create-path]', () => {
      const server = built((s) => {
        (raw(s)['registerTool'] as (...a: unknown[]) => unknown).call(
          s,
          'admin.reset',
          {},
          () => ({ content: [] })
        );
      });

      expect(() => assert_server_scopes(server)).toThrow(
        /"admin.reset" was not registered through the registrar/
      );
    });

    it('fails when a registered tool challenge was replaced after registration [r6 F1 handle-update]', () => {
      const server = built();
      const tool = internals(server)._registeredTools['widgets.get'];
      if (tool === undefined) throw new Error('fixture');
      tool.scopeChallenge = undefined;

      expect(() => assert_server_scopes(server)).toThrow(
        /scope challenge was replaced/
      );
    });

    it('fails for a resource registered on the server directly', () => {
      const server = built((s) => {
        (raw(s)['registerResource'] as (...a: unknown[]) => unknown).call(
          s,
          'secrets',
          'x://secrets',
          { scopeChallenge: requireScopes('widgets:read') },
          () => ({ contents: [] })
        );
      });

      expect(() => assert_server_scopes(server)).toThrow(
        /"x:\/\/secrets" was not registered/
      );
    });

    it('matches static resources by URI: a second resource reusing a registered name and challenge fails [r7 F3 dup-resource-name]', () => {
      const server = built((s) => {
        const summary = internals(s)._registeredResources[
          'widgets://summary'
        ] as unknown as {
          scopeChallenge: unknown;
        };
        (raw(s)['registerResource'] as (...a: unknown[]) => unknown).call(
          s,
          'widgets-summary',
          'widgets://other',
          { scopeChallenge: summary.scopeChallenge },
          () => ({ contents: [] })
        );
      });

      expect(() => assert_server_scopes(server)).toThrow(
        /resource "widgets:\/\/other" was not registered/
      );
    });

    it('refuses a static-resource call for a template entry and the reverse', () => {
      const registrar = new ScopedRegistrar(new_server());

      expect(() =>
        registrar.register_resource('widgets-list' as never, {}, () => ({
          contents: [],
        }))
      ).toThrow(/is a template in RESOURCE_SCOPES/);
      expect(() =>
        registrar.register_resource_template(
          'widgets-summary',
          { list: undefined },
          {},
          () => ({ contents: [] })
        )
      ).toThrow(/is static in RESOURCE_SCOPES/);
    });

    it('refuses a prompt name with no PROMPT_SCOPES entry, and fails the check for a replaced prompt challenge', () => {
      const registrar = new ScopedRegistrar(new_server());
      expect(() =>
        registrar.register_prompt('leak' as never, {}, () => ({ messages: [] }))
      ).toThrow(/prompt "leak" has no scope entry/);

      const server = built();
      const prompt = internals(server)._registeredPrompts[
        'widgets.explain'
      ] as {
        scopeChallenge?: unknown;
      };
      prompt.scopeChallenge = requireScopes('widgets:read');
      expect(() => assert_server_scopes(server)).toThrow(
        /prompt "widgets.explain"/
      );
    });

    it('fails for a prompt registered on the server directly', () => {
      const server = built((s) => {
        (raw(s)['registerPrompt'] as (...a: unknown[]) => unknown).call(
          s,
          'leak',
          {},
          () => ({ messages: [] })
        );
      });

      expect(() => assert_server_scopes(server)).toThrow(/prompt "leak"/);
    });

    it('fails when a scope entry has no registration (both ways)', () => {
      const tools_missing = new_server();
      const r1 = new ScopedRegistrar(tools_missing);
      r1.register_tool('widgets.get', TOOL_DEFINITION, () => ({ content: [] }));
      expect(() => assert_server_scopes(tools_missing)).toThrow(
        /belongs to no registered tool/
      );

      const resources_missing = new_server();
      const r2 = new ScopedRegistrar(resources_missing);
      for (const name of Object.keys(
        TOOL_SCOPES
      ) as (keyof typeof TOOL_SCOPES)[]) {
        r2.register_tool(name, TOOL_DEFINITION, () => ({ content: [] }));
      }
      expect(() => assert_server_scopes(resources_missing)).toThrow(
        /belongs to no registered resource/
      );
    });

    it('fails for a server not built through the registrar', () => {
      expect(() => assert_server_scopes(new_server())).toThrow(
        /not built through the ScopedRegistrar/
      );
    });

    it("fails when the SDK's registry layout is not what the check reads", () => {
      const server = built();
      Object.defineProperty(server, '_registeredTools', { value: undefined });

      expect(() => assert_server_scopes(server)).toThrow(
        /registry layout changed/
      );
    });
  });

  describe('resource template list callbacks [r6 F3 template-list]', () => {
    function template_server(
      list: () => { resources: { uri: string; name: string }[] }
    ): McpServer {
      const server = new_server();
      const registrar = new ScopedRegistrar(server);
      registrar.register_resource_template(
        'widgets-list' as never,
        { list },
        {},
        () => ({ contents: [] })
      );
      return server;
    }

    const SECRET = { uri: 'widgets://w/secret-1', name: 'SECRET-LIST-ENTRY' };

    function listed(server: McpServer, scopes: string[] | undefined): unknown {
      const template =
        internals(server)._registeredResourceTemplates['widgets-list'];
      if (template?.resourceTemplate.listCallback === undefined)
        throw new Error('fixture');
      return template.resourceTemplate.listCallback(
        scopes === undefined
          ? {}
          : { http: { authInfo: { token: 't', clientId: 'c', scopes } } }
      );
    }

    it('lists nothing for a caller without the entry, and the entry for one with it', async () => {
      const server = template_server(() => ({ resources: [SECRET] }));

      await expect(listed(server, ['upstream:read'])).resolves.toEqual({
        resources: [],
      });
      await expect(listed(server, undefined)).resolves.toEqual({
        resources: [],
      });
      await expect(listed(server, ['widgets:read'])).resolves.toEqual({
        resources: [SECRET],
      });
    });

    it('refuses a template with completion callbacks: the SDK calls them with no caller, so they cannot filter by owner [r8 conformance F3]', () => {
      const registrar = new ScopedRegistrar(new_server());
      const with_complete = {
        list: undefined,
        complete: { id: () => ['SECRET-ID-1'] },
      } as unknown as { list: undefined };

      expect(() =>
        registrar.register_resource_template(
          'widgets-list' as never,
          with_complete,
          {},
          () => ({ contents: [] })
        )
      ).toThrow(/completion callbacks/);
    });

    it('fails the live check when a template list callback was swapped for an unguarded one', () => {
      const server = new_server();
      const registrar = new ScopedRegistrar(server);
      for (const name of Object.keys(
        TOOL_SCOPES
      ) as (keyof typeof TOOL_SCOPES)[]) {
        registrar.register_tool(name, TOOL_DEFINITION, () => ({ content: [] }));
      }
      registrar.register_resource_template(
        'widgets-list' as never,
        {
          list: () => ({ resources: [SECRET] }),
        },
        {},
        () => ({ contents: [] })
      );
      const template =
        internals(server)._registeredResourceTemplates['widgets-list'];
      if (template === undefined) throw new Error('fixture');
      template.resourceTemplate = {
        listCallback: () => ({ resources: [SECRET] }),
      };

      expect(() => assert_server_scopes(server)).toThrow(
        /list callback was replaced/
      );
    });

    it('registers a template with no list callback', () => {
      const server = new_server();
      const registrar = new ScopedRegistrar(server);
      registrar.register_resource_template(
        'widgets-list' as never,
        {
          list: undefined,
        },
        {},
        () => ({ contents: [] })
      );

      expect(
        internals(server)._registeredResourceTemplates['widgets-list']
          ?.resourceTemplate.listCallback
      ).toBeUndefined();
    });
  });

  it('every entry matches the scope grammar, never a wildcard or umbrella scope [MCP-NFR-SEC-0009]', () => {
    for (const scopes of [
      ...Object.values(TOOL_SCOPES),
      ...Object.values(RESOURCE_SCOPES).map((entry) => entry.scopes),
    ]) {
      expect(scopes.length).toBeGreaterThan(0);
      for (const scope of scopes) {
        expect(scope).toMatch(SCOPE_GRAMMAR);
        expect(['*', 'admin']).not.toContain(scope);
      }
    }
  });

  it('DECLARED_SCOPES is every tool, resource and prompt scope, deduplicated [MCP-FR-0005]', () => {
    expect(new Set(DECLARED_SCOPES)).toEqual(
      new Set([
        ...Object.values(TOOL_SCOPES).flat(),
        ...Object.values(RESOURCE_SCOPES).flatMap((entry) => entry.scopes),
        ...Object.values(PROMPT_SCOPES).flat(),
      ])
    );
    expect(DECLARED_SCOPES.length).toBe(new Set(DECLARED_SCOPES).size);
  });
});

/**
 * The registrar records what the SDK holds after each registration, since
 * the app-callback guard (ADR-MCP-0011 A1) wraps the scope challenge and the
 * template list callback on the way in. A registration that drops, adds or
 * never stores them fails closed.
 */
describe('ScopedRegistrar reads each registration back [MCP-FR-0008]', () => {
  type Args = unknown[];
  function server_with(
    method: 'registerTool' | 'registerResource' | 'registerPrompt',
    rewrite: (args: Args, original: (...a: Args) => unknown) => unknown
  ): McpServer {
    const server = new McpServer({ name: 't', version: '0' });
    const methods = server as unknown as Record<
      string,
      (...a: Args) => unknown
    >;
    const original = methods[method]!.bind(server);
    methods[method] = (...args: Args): unknown => rewrite(args, original);
    return server;
  }
  const tool = (registrar: ScopedRegistrar): void => {
    registrar.register_tool(
      'widgets.get',
      { description: 'd', inputSchema: z.object({}) },
      () => Promise.resolve({ content: [] })
    );
  };
  const template = (
    registrar: ScopedRegistrar,
    list: (() => Promise<{ resources: [] }>) | undefined
  ): void => {
    registrar.register_resource_template(
      'widgets-list' as never,
      { list },
      {},
      () => Promise.resolve({ contents: [] })
    );
  };
  const rebuild = (args: Args, list: unknown): Args => {
    const target = args[1] as ResourceTemplate;
    return [
      args[0],
      new ResourceTemplate(target.uriTemplate.toString(), {
        list: list as undefined,
      }),
      ...args.slice(2),
    ];
  };

  it('records a challenge the SDK holds in wrapped form, and still detects a later replacement', () => {
    const server = server_with('registerTool', (args, original) => {
      const config = args[1] as { scopeChallenge: (...a: Args) => unknown };
      const inner = config.scopeChallenge;
      return original(
        args[0],
        { ...config, scopeChallenge: (...a: Args) => inner(...a) },
        args[2]
      );
    });
    tool(new ScopedRegistrar(server));
    const tools = (
      server as unknown as {
        _registeredTools: Record<string, { scopeChallenge: unknown }>;
      }
    )._registeredTools;
    expect(tools['widgets.get']?.scopeChallenge).toEqual(expect.any(Function));
    tools['widgets.get']!.scopeChallenge = (): undefined => undefined;
    expect(() => {
      assert_server_scopes(server);
    }).toThrow(/scope challenge was replaced/);
  });

  it('fails when a registration never reaches the SDK registry', () => {
    const server = server_with('registerTool', () => undefined);
    expect(() => {
      tool(new ScopedRegistrar(server));
    }).toThrow(/missing from the server's _registeredTools/);
  });

  it('fails when a tool registration drops its scope challenge', () => {
    const server = server_with('registerTool', (args, original) =>
      original(
        args[0],
        { ...(args[1] as object), scopeChallenge: undefined },
        args[2]
      )
    );
    expect(() => {
      tool(new ScopedRegistrar(server));
    }).toThrow(/scope challenge was dropped or added/);
  });

  it('fails when a scopeless prompt gains a scope challenge on the way in', () => {
    const server = server_with('registerPrompt', (args, original) =>
      original(
        args[0],
        { ...(args[1] as object), scopeChallenge: (): undefined => undefined },
        args[2]
      )
    );
    expect(() => {
      new ScopedRegistrar(server).register_prompt(
        'widgets.explain',
        { description: 'd' },
        () => ({ messages: [] })
      );
    }).toThrow(/scope challenge was dropped or added/);
  });

  it('fails when a template list callback is dropped on the way in', () => {
    const server = server_with('registerResource', (args, original) =>
      original(...rebuild(args, undefined))
    );
    expect(() => {
      template(new ScopedRegistrar(server), () =>
        Promise.resolve({ resources: [] })
      );
    }).toThrow(/list callback was dropped or added/);
  });

  it('fails when a template gains a list callback on the way in', () => {
    const server = server_with('registerResource', (args, original) =>
      original(...rebuild(args, () => Promise.resolve({ resources: [] })))
    );
    expect(() => {
      template(new ScopedRegistrar(server), undefined);
    }).toThrow(/list callback was dropped or added/);
  });
});
