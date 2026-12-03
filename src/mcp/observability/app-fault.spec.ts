import { ResourceTemplate } from '@modelcontextprotocol/server';
import type { PinoLogger } from 'nestjs-pino';

import { NotFoundError } from '@/common/exceptions';

import {
  APP_FAULT_TAG,
  AppFaultError,
  HandledSdkError,
  guard_app_callback,
  install_app_callback_guard,
  is_handled_app_fault,
  report_app_fault,
  type GuardableServer,
} from './app-fault';

type MockLogger = PinoLogger & { error: jest.Mock };

function make_logger(): MockLogger {
  return { error: jest.fn() } as unknown as MockLogger;
}

describe('app-callback guard [MCP-NFR-OBS-0004]', () => {
  it('logs one failure when a sync callback throws, and rethrows a generic AppFaultError', () => {
    const logger = make_logger();
    const guarded = guard_app_callback(
      () => {
        throw new TypeError('planted internal detail');
      },
      logger,
      'A probe'
    );
    let thrown: unknown;
    try {
      guarded();
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(AppFaultError);
    expect((thrown as Error).message).toBe('Internal error');
    expect(logger.error).toHaveBeenCalledTimes(1);
    const [fields, message] = logger.error.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    expect(fields).toMatchObject({
      event: 'failure',
      error_class: 'TypeError',
    });
    expect(message).toBe('A probe failed');
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('planted');
  });

  it('logs one failure when an async callback rejects, and rejects with an AppFaultError', async () => {
    const logger = make_logger();
    const guarded = guard_app_callback(
      () => Promise.reject(new Error('planted')),
      logger,
      'A probe'
    );
    await expect(guarded()).rejects.toBeInstanceOf(AppFaultError);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('passes results through untouched', async () => {
    const logger = make_logger();
    expect(guard_app_callback((a: number) => a + 1, logger, 'x')(1)).toBe(2);
    await expect(
      guard_app_callback(() => Promise.resolve(3), logger, 'x')()
    ).resolves.toBe(3);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('passes a known AppError, and an already-sanitized AppFaultError, through without logging', () => {
    const logger = make_logger();
    const known = new NotFoundError('Widget', 'w-1');
    expect(() =>
      guard_app_callback(
        () => {
          throw known;
        },
        logger,
        'x'
      )()
    ).toThrow(known);
    const sanitized = new AppFaultError();
    expect(() =>
      guard_app_callback(
        () => {
          throw sanitized;
        },
        logger,
        'x'
      )()
    ).toThrow(sanitized);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('recognises an already-logged fault by object or by the tag in rewrapped text, and nothing else', () => {
    const fault = new AppFaultError();
    expect(fault.message).not.toContain(APP_FAULT_TAG);
    expect(String(fault)).toContain(APP_FAULT_TAG);
    expect(is_handled_app_fault(fault)).toBe(true);
    expect(
      is_handled_app_fault(
        new Error(`Uncaught error in notification handler: ${String(fault)}`)
      )
    ).toBe(true);
    const handled = new HandledSdkError('requestState rejected');
    expect(is_handled_app_fault(handled)).toBe(true);
    expect(
      is_handled_app_fault(
        new Error(
          `requestState verification rejected tools/call: ${handled.message}`
        )
      )
    ).toBe(true);
    expect(
      is_handled_app_fault(new Error('AppFaultError Internal error'))
    ).toBe(false);
    expect(
      is_handled_app_fault(new Error('[app-fault:0000000000000000]'))
    ).toBe(false);
  });

  it('report_app_fault logs and returns a new AppFaultError', () => {
    const logger = make_logger();
    expect(report_app_fault(logger, 'not an error', 'A probe')).toBeInstanceOf(
      AppFaultError
    );
    const [fields] = logger.error.mock.calls[0] as [Record<string, unknown>];
    expect(fields).toMatchObject({ error_class: 'UnknownError' });
  });
});

describe('install_app_callback_guard [MCP-NFR-OBS-0004]', () => {
  function make_server(): {
    server: GuardableServer & {
      registerTool: (...a: unknown[]) => unknown;
      registerResource: (...a: unknown[]) => unknown;
      registerPrompt: (...a: unknown[]) => unknown;
      server: { setNotificationHandler: (...a: unknown[]) => unknown };
    };
    calls: Record<string, unknown[][]>;
  } {
    const calls: Record<string, unknown[][]> = {
      registerTool: [],
      registerResource: [],
      registerPrompt: [],
      setNotificationHandler: [],
    };
    const record =
      (name: string) =>
      (...args: unknown[]): string => {
        calls[name]?.push(args);
        return name;
      };
    return {
      server: {
        registerTool: record('registerTool'),
        registerResource: record('registerResource'),
        registerPrompt: record('registerPrompt'),
        server: { setNotificationHandler: record('setNotificationHandler') },
      },
      calls,
    };
  }

  it('guards handlers, config callbacks, ResourceTemplate callbacks and notification handlers; leaves other values alone', () => {
    const logger = make_logger();
    const { server, calls } = make_server();
    install_app_callback_guard(server, logger);
    const throwing = (): never => {
      throw new Error('planted');
    };
    class Other {}
    const other = new Other();

    expect(
      server.registerTool(
        't',
        { title: 'x', scopeChallenge: throwing },
        other,
        throwing
      )
    ).toBe('registerTool');
    const [, config, keptOther, handler] = calls['registerTool']?.[0] as [
      string,
      { title: string; scopeChallenge: () => never },
      unknown,
      () => never,
    ];
    expect(config.title).toBe('x');
    expect(keptOther).toBe(other);
    expect(() => config.scopeChallenge()).toThrow(AppFaultError);
    expect(() => handler()).toThrow(AppFaultError);

    server.registerResource(
      'r',
      new ResourceTemplate('probe://{id}', {
        list: throwing,
        complete: { id: throwing },
      }),
      null
    );
    const template = calls['registerResource']?.[0]?.[1] as ResourceTemplate;
    expect(() => template.listCallback?.({} as never)).toThrow(AppFaultError);
    expect(() => template.completeCallback('id')?.('x')).toThrow(AppFaultError);

    server.registerResource(
      'r2',
      new ResourceTemplate('probe2://{id}', { list: undefined })
    );
    const bare = calls['registerResource']?.[1]?.[1] as ResourceTemplate;
    expect(bare.listCallback).toBeUndefined();

    server.registerPrompt('p', throwing);
    const prompt = calls['registerPrompt']?.[0]?.[1] as () => never;
    expect(() => prompt()).toThrow(AppFaultError);

    server.server.setNotificationHandler('notifications/x', throwing);
    const notification = calls[
      'setNotificationHandler'
    ]?.[0]?.[1] as () => never;
    expect(() => notification()).toThrow(AppFaultError);

    // One failure per throwing callback invoked.
    expect(logger.error).toHaveBeenCalledTimes(6);
  });
});
