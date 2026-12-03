import type { McpServer } from '@modelcontextprotocol/server';
import type { PinoLogger } from 'nestjs-pino';
import { z } from 'zod';

import { NotFoundError } from '@/common/exceptions';

import { install_tool_error_wrapper } from './tool-error-wrapper';

type Handler = (
  args: unknown,
  ctx: unknown
) => Promise<{
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: unknown;
}>;

function make_pino_logger(): {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
} {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function make_server(): { server: McpServer; register: jest.Mock } {
  const register = jest.fn();
  const server = { registerTool: register } as unknown as McpServer;
  return { server, register };
}

describe('install_tool_error_wrapper [ADR-MCP-0011 MCP-NFR-OBS-0004]', () => {
  it('rethrows a known AppError unchanged, so the SDK maps it with its own safe message', async () => {
    const { server, register } = make_server();
    const pinoLogger = make_pino_logger();
    install_tool_error_wrapper(server, pinoLogger as unknown as PinoLogger);

    const original: Handler = jest
      .fn()
      .mockRejectedValue(new NotFoundError('Widget', 'w-1'));
    server.registerTool('widgets.get', {}, original as never);
    const wrapped = register.mock.calls[0]?.[2] as Handler;

    await expect(wrapped({}, {})).rejects.toBeInstanceOf(NotFoundError);
    expect(pinoLogger.error).not.toHaveBeenCalled();
  });

  it('maps an unexpected error to a generic isError result and logs exactly one failure line, never leaking the original message [MCP-NFR-OBS-0004]', async () => {
    const { server, register } = make_server();
    const pinoLogger = make_pino_logger();
    install_tool_error_wrapper(server, pinoLogger as unknown as PinoLogger);

    const marker = 'planted-marker-connection-string-secret';
    const original: Handler = jest.fn().mockRejectedValue(new Error(marker));
    server.registerTool('widgets.get', {}, original as never);
    const wrapped = register.mock.calls[0]?.[2] as Handler;

    const result = await wrapped({}, {});

    expect(result).toEqual({
      content: [
        {
          type: 'text',
          text: 'The tool failed unexpectedly. Try again later.',
        },
      ],
      isError: true,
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
    expect(JSON.stringify(fields)).not.toContain(marker);
  });

  it('maps a non-Error rejection to a generic isError result too', async () => {
    const { server, register } = make_server();
    const pinoLogger = make_pino_logger();
    install_tool_error_wrapper(server, pinoLogger as unknown as PinoLogger);

    const original: Handler = jest
      .fn()
      .mockRejectedValue('a plain string rejection');
    server.registerTool('widgets.get', {}, original as never);
    const wrapped = register.mock.calls[0]?.[2] as Handler;

    const result = await wrapped({}, {});

    expect(result.isError).toBe(true);
    const [fields] = pinoLogger.error.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(fields).toMatchObject({ error_class: 'UnknownError' });
  });

  it('passes through a successful result unchanged', async () => {
    const { server, register } = make_server();
    const pinoLogger = make_pino_logger();
    install_tool_error_wrapper(server, pinoLogger as unknown as PinoLogger);

    const success = { content: [{ type: 'text', text: 'ok' }] };
    const original: Handler = jest.fn().mockResolvedValue(success);
    server.registerTool('widgets.get', {}, original as never);
    const wrapped = register.mock.calls[0]?.[2] as Handler;

    await expect(wrapped({ id: 'w-1' }, {})).resolves.toBe(success);
    expect(original).toHaveBeenCalledWith({ id: 'w-1' }, {});
  });

  const OutputSchema = z.object({
    name: z.string(),
    createdAt: z.iso.datetime(),
  });

  it('maps output that fails its own output schema to a generic isError result and logs exactly one failure line, never leaking the bad field [MCP-NFR-OBS-0004]', async () => {
    const { server, register } = make_server();
    const pinoLogger = make_pino_logger();
    install_tool_error_wrapper(server, pinoLogger as unknown as PinoLogger);

    const marker = 'planted-marker-not-a-real-datetime';
    const original: Handler = jest.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { name: 'gizmo', createdAt: marker },
    });
    server.registerTool(
      'widgets.get',
      { outputSchema: OutputSchema },
      original as never
    );
    const wrapped = register.mock.calls[0]?.[2] as Handler;

    const result = await wrapped({}, {});

    expect(result).toEqual({
      content: [
        {
          type: 'text',
          text: 'The tool failed unexpectedly. Try again later.',
        },
      ],
      isError: true,
    });
    expect(pinoLogger.error).toHaveBeenCalledTimes(1);
    const [fields, event] = pinoLogger.error.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    // The failure line's safe message is pino's message argument.
    expect(event).toBe(
      'widgets.get produced output that failed its own output schema'
    );
    expect(fields).toMatchObject({
      event: 'failure',
      error_class: 'ToolOutputSchemaError',
    });
    expect(JSON.stringify(fields)).not.toContain(marker);
    expect(JSON.stringify(result)).not.toContain(marker);
  });

  it('passes through output that satisfies its own output schema unchanged', async () => {
    const { server, register } = make_server();
    const pinoLogger = make_pino_logger();
    install_tool_error_wrapper(server, pinoLogger as unknown as PinoLogger);

    const success = {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { name: 'gizmo', createdAt: '2026-09-30T00:00:00Z' },
    };
    const original: Handler = jest.fn().mockResolvedValue(success);
    server.registerTool(
      'widgets.get',
      { outputSchema: OutputSchema },
      original as never
    );
    const wrapped = register.mock.calls[0]?.[2] as Handler;

    await expect(wrapped({}, {})).resolves.toBe(success);
    expect(pinoLogger.error).not.toHaveBeenCalled();
  });

  it('never validates output for an isError result, even when an output schema is declared', async () => {
    const { server, register } = make_server();
    const pinoLogger = make_pino_logger();
    install_tool_error_wrapper(server, pinoLogger as unknown as PinoLogger);

    const errorResult = {
      content: [{ type: 'text', text: 'not found' }],
      isError: true,
    };
    const original: Handler = jest.fn().mockResolvedValue(errorResult);
    server.registerTool(
      'widgets.get',
      { outputSchema: OutputSchema },
      original as never
    );
    const wrapped = register.mock.calls[0]?.[2] as Handler;

    await expect(wrapped({}, {})).resolves.toBe(errorResult);
    expect(pinoLogger.error).not.toHaveBeenCalled();
  });

  it('forwards name and config to the underlying registerTool unchanged', () => {
    const { server, register } = make_server();
    install_tool_error_wrapper(
      server,
      make_pino_logger() as unknown as PinoLogger
    );

    const config = { title: 'Get widget' };
    server.registerTool('widgets.get', config, jest.fn() as never);

    expect(register).toHaveBeenCalledWith(
      'widgets.get',
      config,
      expect.any(Function)
    );
  });
});
