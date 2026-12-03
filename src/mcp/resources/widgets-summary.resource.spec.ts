import type { McpServer, ServerContext } from '@modelcontextprotocol/server';

import { register_widgets_summary_resource } from './widgets-summary.resource';

import type { VerifiedCaller } from '@/mcp/auth/verified-caller';
import { mint_verified_caller } from '@/mcp/auth/verified-caller.fixture';
import { ScopedRegistrar } from '@/mcp/scope-registration';
import { fake_sdk_server } from '@/mcp/sdk-registry.fixture';

// Real callers, built through the verifier (a VerifiedCaller cannot be
// built by hand). Map key is a test label; each of these callers has
// owner_key `user:<label>`.
const CALLERS = new Map<string, VerifiedCaller>();

beforeAll(async () => {
  for (const subject of ['user-a', 'user-b']) {
    CALLERS.set(subject, await mint_verified_caller({ subject }));
  }
});

type Handler = (
  uri: URL,
  ctx: ServerContext
) => Promise<{
  contents: Array<{ uri: string; mimeType?: string; text?: string }>;
}>;

function make_server(): { server: McpServer; getHandler: () => Handler } {
  let handler!: Handler;
  const server = fake_sdk_server({
    registerResource: (
      _name: string,
      _uri: string,
      _config: unknown,
      cb: Handler
    ) => {
      handler = cb;
      return {};
    },
  });
  return { server, getHandler: () => handler };
}

function ctx(clientId: string | undefined): ServerContext {
  return {
    http:
      clientId === undefined
        ? undefined
        : {
            authInfo: {
              clientId,
              token: 't',
              scopes: [],
              caller: CALLERS.get(clientId),
            },
          },
  } as unknown as ServerContext;
}

describe('widgets://summary resource', () => {
  it('reports the count of widgets owned by the caller', async () => {
    const widgetsService = { count_widgets: jest.fn().mockResolvedValue(2) };
    const { server, getHandler } = make_server();
    register_widgets_summary_resource(new ScopedRegistrar(server), {
      widgetsService: widgetsService as never,
    });

    const result = await getHandler()(
      new URL('widgets://summary'),
      ctx('user-a')
    );

    expect(widgetsService.count_widgets).toHaveBeenCalledWith('user:user-a');
    const body = JSON.parse(result.contents[0]?.text as string) as {
      count: number;
    };
    expect(body.count).toBe(2);
  });

  it('reports 0 when there is no authenticated caller (defense in depth)', async () => {
    const widgetsService = { count_widgets: jest.fn() };
    const { server, getHandler } = make_server();
    register_widgets_summary_resource(new ScopedRegistrar(server), {
      widgetsService: widgetsService as never,
    });

    const result = await getHandler()(
      new URL('widgets://summary'),
      ctx(undefined)
    );

    expect(widgetsService.count_widgets).not.toHaveBeenCalled();
    const body = JSON.parse(result.contents[0]?.text as string) as {
      count: number;
    };
    expect(body.count).toBe(0);
  });
});
