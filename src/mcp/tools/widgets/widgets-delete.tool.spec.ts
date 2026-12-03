import type { McpServer, ServerContext } from '@modelcontextprotocol/server';

import { NotFoundError } from '@/common/exceptions';

import { register_widgets_delete_tool } from './widgets-delete.tool';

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
  content?: unknown[];
  resultType?: string;
  requestState?: string;
}>;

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

function ctx(
  clientId: string | undefined,
  inputResponses?: Record<string, unknown>,
  requestStateValue?: unknown
): ServerContext {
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
    mcpReq: {
      method: 'tools/call',
      inputResponses,
      requestState: () => requestStateValue,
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

describe('widgets.delete tool', () => {
  it('returns Authentication required with no authInfo (defense in depth)', async () => {
    const deps = {
      widgetsService: { delete_widget: jest.fn() },
      requestState: { codec: { mint: jest.fn() } },
      pinoLogger: make_pino_logger(),
    };
    const { server, getHandler } = make_server();
    register_widgets_delete_tool(new ScopedRegistrar(server), deps as never);

    const result = await getHandler()({ id: 'w-1' }, ctx(undefined));

    expect(result).toMatchObject({ isError: true });
  });

  it('the first call mints requestState and asks for confirmation, deleting nothing', async () => {
    const mint = jest.fn().mockResolvedValue('signed-state');
    const deps = {
      widgetsService: { delete_widget: jest.fn() },
      requestState: { codec: { mint } },
      pinoLogger: make_pino_logger(),
    };
    const { server, getHandler } = make_server();
    register_widgets_delete_tool(new ScopedRegistrar(server), deps as never);

    const result = await getHandler()({ id: 'w-1' }, ctx('user-a'));

    expect(mint).toHaveBeenCalledWith({ widgetId: 'w-1' }, expect.anything());
    expect(result).toMatchObject({
      resultType: 'input_required',
      requestState: 'signed-state',
    });
    expect(deps.widgetsService.delete_widget).not.toHaveBeenCalled();
  });

  it('rejects a confirmed retry whose requestState is missing (no verified state at all)', async () => {
    const deps = {
      widgetsService: { delete_widget: jest.fn() },
      requestState: { codec: { mint: jest.fn() } },
      pinoLogger: make_pino_logger(),
    };
    const { server, getHandler } = make_server();
    register_widgets_delete_tool(new ScopedRegistrar(server), deps as never);

    const result = await getHandler()(
      { id: 'w-1' },
      ctx(
        'user-a',
        { confirm: { action: 'accept', content: { confirm: true } } },
        undefined
      )
    );

    expect(result).toMatchObject({ isError: true });
    expect(deps.widgetsService.delete_widget).not.toHaveBeenCalled();
  });

  it('rejects a confirmed retry whose requestState names a different widget', async () => {
    const deps = {
      widgetsService: { delete_widget: jest.fn() },
      requestState: { codec: { mint: jest.fn() } },
      pinoLogger: make_pino_logger(),
    };
    const { server, getHandler } = make_server();
    register_widgets_delete_tool(new ScopedRegistrar(server), deps as never);

    const result = await getHandler()(
      { id: 'w-1' },
      ctx(
        'user-a',
        { confirm: { action: 'accept', content: { confirm: true } } },
        { widgetId: 'w-2' }
      )
    );

    expect(result).toMatchObject({ isError: true });
    expect(deps.widgetsService.delete_widget).not.toHaveBeenCalled();
  });

  it('deletes the widget when confirmed and requestState matches', async () => {
    const deps = {
      widgetsService: { delete_widget: jest.fn().mockResolvedValue(undefined) },
      requestState: { codec: { mint: jest.fn() } },
      pinoLogger: make_pino_logger(),
    };
    const { server, getHandler } = make_server();
    register_widgets_delete_tool(new ScopedRegistrar(server), deps as never);

    const result = await getHandler()(
      { id: 'w-1' },
      ctx(
        'user-a',
        { confirm: { action: 'accept', content: { confirm: true } } },
        { widgetId: 'w-1' }
      )
    );

    expect(deps.widgetsService.delete_widget).toHaveBeenCalledWith(
      'w-1',
      'user:user-a'
    );
    expect(result).toMatchObject({
      structuredContent: { deleted: true, id: 'w-1' },
    });
  });

  it('returns a safe isError when the confirmed delete targets a widget that no longer exists', async () => {
    const deps = {
      widgetsService: {
        delete_widget: jest
          .fn()
          .mockRejectedValue(new NotFoundError('Widget', 'w-1')),
      },
      requestState: { codec: { mint: jest.fn() } },
      pinoLogger: make_pino_logger(),
    };
    const { server, getHandler } = make_server();
    register_widgets_delete_tool(new ScopedRegistrar(server), deps as never);

    const result = await getHandler()(
      { id: 'w-1' },
      ctx(
        'user-a',
        { confirm: { action: 'accept', content: { confirm: true } } },
        { widgetId: 'w-1' }
      )
    );

    expect(result).toMatchObject({ isError: true });
  });

  it('logs exactly one failure line and returns a safe isError for an unexpected failure during confirmed delete [MCP-NFR-OBS-0004]', async () => {
    const deps = {
      widgetsService: {
        delete_widget: jest
          .fn()
          .mockRejectedValue(new Error('connection reset')),
      },
      requestState: { codec: { mint: jest.fn() } },
      pinoLogger: make_pino_logger(),
    };
    const { server, getHandler } = make_server();
    register_widgets_delete_tool(new ScopedRegistrar(server), deps as never);

    const result = await getHandler()(
      { id: 'w-1' },
      ctx(
        'user-a',
        { confirm: { action: 'accept', content: { confirm: true } } },
        { widgetId: 'w-1' }
      )
    );

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: 'Could not delete the widget' }],
    });
    expect(deps.pinoLogger.error).toHaveBeenCalledTimes(1);
    const [fields, event] = deps.pinoLogger.error.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    // The failure line's safe message is pino's message argument.
    expect(event).toBe('widgets.delete failed unexpectedly');
    expect(fields).toMatchObject({
      event: 'failure',
      error_class: 'Error',
    });
    expect(JSON.stringify(fields)).not.toContain('connection reset');
  });

  it('logs and returns a safe isError for a non-Error rejection during confirmed delete', async () => {
    const deps = {
      widgetsService: {
        delete_widget: jest.fn().mockRejectedValue('a plain string rejection'),
      },
      requestState: { codec: { mint: jest.fn() } },
      pinoLogger: make_pino_logger(),
    };
    const { server, getHandler } = make_server();
    register_widgets_delete_tool(new ScopedRegistrar(server), deps as never);

    const result = await getHandler()(
      { id: 'w-1' },
      ctx(
        'user-a',
        { confirm: { action: 'accept', content: { confirm: true } } },
        { widgetId: 'w-1' }
      )
    );

    expect(result).toMatchObject({ isError: true });
  });
});
