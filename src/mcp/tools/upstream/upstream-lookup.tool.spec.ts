import type { McpServer, ServerContext } from '@modelcontextprotocol/server';

import { UpstreamError } from '@/upstream/example-directory/example-directory.client';
import type { VerifiedCaller } from '@/mcp/auth/verified-caller';
import { mint_verified_caller } from '@/mcp/auth/verified-caller.fixture';

import { register_upstream_lookup_tool } from './upstream-lookup.tool';
import { ScopedRegistrar } from '@/mcp/scope-registration';
import { fake_sdk_server } from '@/mcp/sdk-registry.fixture';

type Handler = (
  input: { query: string },
  ctx: ServerContext
) => Promise<{ isError?: boolean; structuredContent?: unknown }>;

function make_server(): { server: McpServer; getHandler: () => Handler } {
  let handler!: Handler;
  const server = fake_sdk_server({
    registerTool: (_name: string, _config: unknown, cb: Handler) => {
      handler = cb;
      return {};
    },
  });
  return { server, getHandler: () => handler };
}

function make_pino_logger(): {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
} {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

let caller: VerifiedCaller;
let CTX: ServerContext;

beforeAll(async () => {
  caller = await mint_verified_caller({ subject: 'user-a' });
  CTX = {
    http: { authInfo: { token: 't', clientId: 'user-a', scopes: [], caller } },
  } as unknown as ServerContext;
});

describe('upstream.lookup tool', () => {
  it('passes the verified caller from the auth context to the client [MCP-FR-0011]', async () => {
    const directoryClient = { lookup: jest.fn().mockResolvedValue(null) };
    const { server, getHandler } = make_server();
    register_upstream_lookup_tool(new ScopedRegistrar(server), {
      directoryClient: directoryClient as never,
      pinoLogger: make_pino_logger() as never,
    });

    await getHandler()({ query: 'item' }, CTX);

    expect(directoryClient.lookup).toHaveBeenCalledWith(caller, 'item');
  });

  it('returns a safe isError and never calls the client when the context has no verified caller', async () => {
    const directoryClient = { lookup: jest.fn() };
    const { server, getHandler } = make_server();
    register_upstream_lookup_tool(new ScopedRegistrar(server), {
      directoryClient: directoryClient as never,
      pinoLogger: make_pino_logger() as never,
    });

    const noAuth = await getHandler()({ query: 'q' }, {} as ServerContext);
    const forged = await getHandler()({ query: 'q' }, {
      http: {
        authInfo: {
          token: 't',
          clientId: 'victim',
          scopes: [],
          caller: { subject: 'victim', scopes: [] },
        },
      },
    } as unknown as ServerContext);

    expect(noAuth).toMatchObject({ isError: true });
    expect(forged).toMatchObject({ isError: true });
    expect(directoryClient.lookup).not.toHaveBeenCalled();
  });

  it('returns the matched item as structuredContent', async () => {
    const directoryClient = {
      lookup: jest
        .fn()
        .mockResolvedValue({ id: 'd-1', name: 'Item', description: 'desc' }),
    };
    const { server, getHandler } = make_server();
    register_upstream_lookup_tool(new ScopedRegistrar(server), {
      directoryClient: directoryClient as never,
      pinoLogger: make_pino_logger() as never,
    });

    const result = await getHandler()({ query: 'item' }, CTX);

    expect(result).toMatchObject({
      structuredContent: { item: { id: 'd-1' } },
    });
  });

  it('returns a null item with no error when nothing matches', async () => {
    const directoryClient = { lookup: jest.fn().mockResolvedValue(null) };
    const { server, getHandler } = make_server();
    register_upstream_lookup_tool(new ScopedRegistrar(server), {
      directoryClient: directoryClient as never,
      pinoLogger: make_pino_logger() as never,
    });

    const result = await getHandler()({ query: 'nothing' }, CTX);

    expect(result).toMatchObject({ structuredContent: { item: null } });
    expect(result.isError).not.toBe(true);
  });

  it('maps an anticipated UpstreamError to a safe isError without a failure event', async () => {
    const directoryClient = {
      lookup: jest
        .fn()
        .mockRejectedValue(
          new UpstreamError('upstream directory service returned an error')
        ),
    };
    const pinoLogger = make_pino_logger();
    const { server, getHandler } = make_server();
    register_upstream_lookup_tool(new ScopedRegistrar(server), {
      directoryClient: directoryClient as never,
      pinoLogger: pinoLogger as never,
    });

    const result = await getHandler()({ query: 'q' }, CTX);

    expect(result).toMatchObject({ isError: true });
    // Anticipated (the client already logged call.start/call.end) — not an
    // "unexpected exception" (MCP-NFR-OBS-0004), so no failure line here.
    expect(pinoLogger.error).not.toHaveBeenCalled();
  });

  it('logs exactly one failure line for an unexpected (non-UpstreamError) rejection [MCP-NFR-OBS-0004]', async () => {
    const directoryClient = {
      lookup: jest.fn().mockRejectedValue(new Error('boom')),
    };
    const pinoLogger = make_pino_logger();
    const { server, getHandler } = make_server();
    register_upstream_lookup_tool(new ScopedRegistrar(server), {
      directoryClient: directoryClient as never,
      pinoLogger: pinoLogger as never,
    });

    const result = await getHandler()({ query: 'q' }, CTX);

    expect(result).toMatchObject({ isError: true });
    expect(pinoLogger.error).toHaveBeenCalledTimes(1);
    const [fields, event] = pinoLogger.error.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    // The failure line's safe message is pino's message argument.
    expect(event).toBe('upstream.lookup failed unexpectedly');
    expect(fields).toMatchObject({
      event: 'failure',
      error_class: 'Error',
    });
    expect(JSON.stringify(fields)).not.toContain('boom');
  });

  it('logs a failure line for a non-Error rejection', async () => {
    const directoryClient = {
      lookup: jest.fn().mockRejectedValue('a plain string rejection'),
    };
    const pinoLogger = make_pino_logger();
    const { server, getHandler } = make_server();
    register_upstream_lookup_tool(new ScopedRegistrar(server), {
      directoryClient: directoryClient as never,
      pinoLogger: pinoLogger as never,
    });

    const result = await getHandler()({ query: 'q' }, CTX);

    expect(result).toMatchObject({ isError: true });
    const [fields] = pinoLogger.error.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(fields).toMatchObject({ error_class: 'UnknownError' });
  });
});
