import type { PinoLogger } from 'nestjs-pino';

import { run_with_trace_context } from './trace-context';
import {
  CALL_START_LEVEL,
  REAUTHENTICATE_ERROR_CATEGORY,
  with_call_logging,
  with_db_call_logging,
  type CallLoggerDeps,
} from './call-logger';

function make_pino_logger(): {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
  debug: jest.Mock;
} {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
}

function make_deps(pinoLogger = make_pino_logger()): {
  deps: CallLoggerDeps;
  pinoLogger: ReturnType<typeof make_pino_logger>;
} {
  return {
    deps: { pinoLogger: pinoLogger as unknown as PinoLogger },
    pinoLogger,
  };
}

describe('with_call_logging [ADR-MCP-0011 Amendment A1, MCP-NFR-OBS-0003]', () => {
  it('logs call.start then call.end (ok) around a successful call, with a fresh call_id and defaulted attempt 1', async () => {
    const { deps, pinoLogger } = make_deps();

    const result = await with_call_logging(
      deps,
      { target: 'upstream-api', operation: 'GET /v1/items' },
      async (report) => {
        await Promise.resolve();
        report({ outcome: 'ok', status: 200 });
        return 'value';
      }
    );

    expect(result).toBe('value');
    expect(pinoLogger.info).toHaveBeenCalledTimes(2);
    const [startFields, startEvent] = pinoLogger.info.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    const [endFields, endEvent] = pinoLogger.info.mock.calls[1] as [
      Record<string, unknown>,
      string,
    ];
    expect(startEvent).toBe('call.start');
    expect(endEvent).toBe('call.end');
    expect(startFields).toMatchObject({
      target: 'upstream-api',
      operation: 'GET /v1/items',
      attempt: 1,
    });
    expect(endFields).toMatchObject({ outcome: 'ok', status: 200 });
    expect(startFields['call_id']).toBe(endFields['call_id']);
  });

  it('defaults outcome to error/unexpected when fn throws without calling report', async () => {
    const { deps, pinoLogger } = make_deps();
    const boom = new Error('boom');

    await expect(
      with_call_logging(
        deps,
        { target: 'upstream-api', operation: 'GET /x' },
        () => {
          throw boom;
        }
      )
    ).rejects.toBe(boom);

    expect(pinoLogger.error).toHaveBeenCalledTimes(1);
    const [endFields] = pinoLogger.error.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(endFields).toMatchObject({
      outcome: 'error',
      error_category: 'unexpected',
    });
  });

  it('rethrows the ORIGINAL error unchanged, never wrapping it', async () => {
    const { deps } = make_deps();
    class CustomError extends Error {}
    const original = new CustomError('specific');

    await expect(
      with_call_logging(deps, { target: 'db', operation: 'x' }, (report) => {
        report({ outcome: 'error', errorCategory: 'database_error' });
        return Promise.reject(original);
      })
    ).rejects.toBe(original);
  });

  it('honors an explicit attempt number', async () => {
    const { deps, pinoLogger } = make_deps();

    await with_call_logging(
      deps,
      { target: 'upstream-api', operation: 'GET /x', attempt: 2 },
      async (report) => {
        await Promise.resolve();
        report({ outcome: 'ok' });
      }
    );

    const [startFields] = pinoLogger.info.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(startFields['attempt']).toBe(2);
  });

  it('reads trace_id and the principal fields from request-scoped context', async () => {
    const { deps, pinoLogger } = make_deps();

    await run_with_trace_context('trace-xyz', async () => {
      await with_call_logging(
        deps,
        { target: 'upstream-api', operation: 'GET /x' },
        async (report) => {
          await Promise.resolve();
          report({ outcome: 'ok' });
        }
      );
    });

    const [startFields] = pinoLogger.info.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(startFields['trace_id']).toBe('trace-xyz');
  });

  it('assigns a fresh trace id when called outside any request context', async () => {
    const { deps, pinoLogger } = make_deps();

    await with_call_logging(
      deps,
      { target: 'upstream-api', operation: 'GET /x' },
      async (report) => {
        await Promise.resolve();
        report({ outcome: 'ok' });
      }
    );

    const [startFields] = pinoLogger.info.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(typeof startFields['trace_id']).toBe('string');
  });

  describe('levels', () => {
    it('call.start is info, never debug, in every environment (owner decision, ADR-MCP-0011 Amendment A1)', async () => {
      expect(CALL_START_LEVEL).toBe('info');
      const { deps, pinoLogger } = make_deps();
      await with_call_logging(
        deps,
        { target: 'upstream-api', operation: 'GET /x' },
        async (report) => {
          await Promise.resolve();
          report({ outcome: 'ok' });
        }
      );
      expect(pinoLogger.debug).not.toHaveBeenCalled();
      const [, startEvent] = pinoLogger.info.mock.calls[0] as [
        Record<string, unknown>,
        string,
      ];
      expect(startEvent).toBe('call.start');
    });

    it.each([
      ['ok', true, 'info'],
      ['ok', false, 'info'],
      ['rate_limited', false, 'warn'],
      // A 429 with no retry left is a failure after retries.
      ['rate_limited', true, 'error'],
      ['error', false, 'error'],
      ['timeout', true, 'error'],
      ['invalid_response', true, 'error'],
    ] as const)(
      'call.end for outcome %s (final attempt: %s) logs at %s',
      async (outcome, finalAttempt, level) => {
        const { deps, pinoLogger } = make_deps();

        await with_call_logging(
          deps,
          { target: 'upstream-api', operation: 'GET /x', finalAttempt },
          async (report) => {
            await Promise.resolve();
            report({ outcome });
          }
        );

        expect(pinoLogger[level]).toHaveBeenCalled();
        const call = pinoLogger[level].mock.calls.find(
          ([, event]: [unknown, string]) => event === 'call.end'
        );
        expect(call?.[0]).toMatchObject({ outcome });
      }
    );

    it.each([
      [REAUTHENTICATE_ERROR_CATEGORY, 'warn'],
      ['unauthorized', 'error'],
      [undefined, 'error'],
    ] as const)(
      'call.end for an error with category %s logs at %s (a 401 answered by re-auth is an expected rejection)',
      async (errorCategory, level) => {
        const { deps, pinoLogger } = make_deps();

        await with_call_logging(
          deps,
          { target: 'upstream-api', operation: 'GET /x', finalAttempt: false },
          async (report) => {
            await Promise.resolve();
            report({
              outcome: 'error',
              status: 401,
              ...(errorCategory === undefined ? {} : { errorCategory }),
            });
          }
        );

        const call = pinoLogger[level].mock.calls.find(
          ([, event]: [unknown, string]) => event === 'call.end'
        );
        expect(call?.[0]).toMatchObject({ outcome: 'error', status: 401 });
      }
    );

    it('a rate_limited call.end with no finalAttempt given counts as final and logs at error', async () => {
      const { deps, pinoLogger } = make_deps();
      await with_call_logging(
        deps,
        { target: 'upstream-api', operation: 'GET /x' },
        async (report) => {
          await Promise.resolve();
          report({ outcome: 'rate_limited', status: 429 });
        }
      );
      expect(pinoLogger.warn).not.toHaveBeenCalled();
      expect(pinoLogger.error).toHaveBeenCalledTimes(1);
    });
  });
});

describe('request_id on call lines [MCP-NFR-OBS-0005]', () => {
  it('adds request_id to call.start and call.end when the request carries one, and omits it otherwise', async () => {
    const withId = make_deps();
    await run_with_trace_context(
      'a'.repeat(32),
      () =>
        with_call_logging(
          withId.deps,
          { target: 'upstream-api', operation: 'GET /x' },
          async (report) => {
            await Promise.resolve();
            report({ outcome: 'ok' });
          }
        ),
      'client-req-7'
    );
    for (const [fields] of withId.pinoLogger.info.mock.calls as [
      Record<string, unknown>,
    ][]) {
      expect(fields['request_id']).toBe('client-req-7');
    }

    const without = make_deps();
    await with_call_logging(
      without.deps,
      { target: 'upstream-api', operation: 'GET /x' },
      async (report) => {
        await Promise.resolve();
        report({ outcome: 'ok' });
      }
    );
    const [startFields] = without.pinoLogger.info.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(startFields).not.toHaveProperty('request_id');
  });
});

describe('with_db_call_logging [MCP-NFR-OBS-0003]', () => {
  it('reports ok on success', async () => {
    const { deps, pinoLogger } = make_deps();

    const value = await with_db_call_logging(
      deps,
      'widgets.find_by_id_for_owner',
      () => Promise.resolve('row')
    );

    expect(value).toBe('row');
    const [endFields] = pinoLogger.info.mock.calls[1] as [
      Record<string, unknown>,
    ];
    expect(endFields).toMatchObject({ target: 'db', outcome: 'ok' });
  });

  it('reports error with errorCategory database_error and rethrows the original error on failure', async () => {
    const { deps, pinoLogger } = make_deps();
    const dbError = new Error('connection lost');

    await expect(
      with_db_call_logging(deps, 'widgets.find_by_id_for_owner', () =>
        Promise.reject(dbError)
      )
    ).rejects.toBe(dbError);

    const [endFields] = pinoLogger.error.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(endFields).toMatchObject({
      target: 'db',
      outcome: 'error',
      error_category: 'database_error',
    });
  });
});
