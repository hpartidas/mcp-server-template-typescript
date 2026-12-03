import type { McpServer, ServerContext } from '@modelcontextprotocol/server';

import { NotFoundError } from '@/common/exceptions';

import { register_widgets_get_tool } from './widgets-get.tool';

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
  input: { id: string },
  ctx: ServerContext
) => Promise<{
  isError?: boolean;
  structuredContent?: unknown;
  content: unknown[];
}>;

function make_server(): { server: McpServer; getHandler: () => Handler } {
  let handler!: Handler;
  const server = fake_sdk_server({
    registerTool: (_name: string, _config: unknown, cb: Handler) => {
      handler = cb;
      return {};
    },
  });
  // A method, not a property getter: destructuring below must not evaluate
  // it before register_widgets_get_tool has set the closure variable.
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

function make_pino_logger(): {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
} {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

describe('widgets.get tool', () => {
  it('returns structuredContent on success', async () => {
    const widgetsService = {
      get_widget: jest.fn().mockResolvedValue({
        id: 'w-1',
        name: 'gizmo',
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    };
    const { server, getHandler } = make_server();
    register_widgets_get_tool(new ScopedRegistrar(server), {
      widgetsService: widgetsService as never,
      pinoLogger: make_pino_logger() as never,
    });

    const result = await getHandler()({ id: 'w-1' }, ctx('user-a'));

    expect(widgetsService.get_widget).toHaveBeenCalledWith(
      'w-1',
      'user:user-a'
    );
    expect(result).toMatchObject({
      structuredContent: { id: 'w-1', name: 'gizmo' },
    });
  });

  it('returns a safe isError when the widget is not found', async () => {
    const widgetsService = {
      get_widget: jest
        .fn()
        .mockRejectedValue(new NotFoundError('Widget', 'missing')),
    };
    const { server, getHandler } = make_server();
    register_widgets_get_tool(new ScopedRegistrar(server), {
      widgetsService: widgetsService as never,
      pinoLogger: make_pino_logger() as never,
    });

    const result = await getHandler()({ id: 'missing' }, ctx('user-a'));

    expect(result).toMatchObject({ isError: true });
  });

  it('logs exactly one failure line and returns a safe isError for an unexpected failure [MCP-NFR-OBS-0004]', async () => {
    const widgetsService = {
      get_widget: jest.fn().mockRejectedValue(new Error('connection reset')),
    };
    const pinoLogger = make_pino_logger();
    const { server, getHandler } = make_server();
    register_widgets_get_tool(new ScopedRegistrar(server), {
      widgetsService: widgetsService as never,
      pinoLogger: pinoLogger as never,
    });

    const result = await getHandler()({ id: 'w-1' }, ctx('user-a'));

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: 'Could not read the widget' }],
    });
    expect(pinoLogger.error).toHaveBeenCalledTimes(1);
    const [fields, event] = pinoLogger.error.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    // The failure line's safe message is pino's message argument.
    expect(event).toBe('widgets.get failed unexpectedly');
    expect(fields).toMatchObject({
      event: 'failure',
      error_class: 'Error',
    });
    expect(JSON.stringify(fields)).not.toContain('connection reset');
  });

  it('logs and returns a safe isError for a non-Error rejection', async () => {
    const widgetsService = {
      get_widget: jest.fn().mockRejectedValue('a plain string rejection'),
    };
    const pinoLogger = make_pino_logger();
    const { server, getHandler } = make_server();
    register_widgets_get_tool(new ScopedRegistrar(server), {
      widgetsService: widgetsService as never,
      pinoLogger: pinoLogger as never,
    });

    const result = await getHandler()({ id: 'w-1' }, ctx('user-a'));

    expect(result).toMatchObject({ isError: true });
    const [fields] = pinoLogger.error.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(fields).toMatchObject({ error_class: 'UnknownError' });
  });

  it('returns Authentication required when no authInfo is present (defense in depth)', async () => {
    const widgetsService = { get_widget: jest.fn() };
    const { server, getHandler } = make_server();
    register_widgets_get_tool(new ScopedRegistrar(server), {
      widgetsService: widgetsService as never,
      pinoLogger: make_pino_logger() as never,
    });

    const result = await getHandler()({ id: 'w-1' }, ctx(undefined));

    expect(result).toMatchObject({ isError: true });
    expect(widgetsService.get_widget).not.toHaveBeenCalled();
  });
});
