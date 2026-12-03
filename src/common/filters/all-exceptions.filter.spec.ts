import {
  type ArgumentsHost,
  BadRequestException,
  HttpException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { z, type ZodError } from 'zod';

import { type ConfigService } from '../../config/config.service';
import { ForbiddenError, NotFoundError } from '../exceptions/app.exception';

import { AllExceptionsFilter } from './all-exceptions.filter';

interface CapturedReply {
  status: jest.Mock;
  send: jest.Mock;
  statusCode?: number;
  body?: unknown;
}

function createReply(): CapturedReply {
  const reply: CapturedReply = {
    status: jest.fn((code: number) => {
      reply.statusCode = code;
      return reply;
    }),
    send: jest.fn((body: unknown) => {
      reply.body = body;
      return reply;
    }),
  };
  return reply;
}

function createHost(reply: CapturedReply): ArgumentsHost {
  const request = {
    method: 'GET',
    url: '/resource?token=planted-query-secret',
    ip: '203.0.113.7',
  };
  return {
    switchToHttp: () => ({
      getResponse: () => reply,
      getRequest: () => request,
    }),
  } as unknown as ArgumentsHost;
}

function make_pino_logger(): { error: jest.Mock } {
  return { error: jest.fn() };
}

function makeFilter(
  nodeEnv: 'development' | 'production',
  pinoLogger: { error: jest.Mock } = make_pino_logger()
): AllExceptionsFilter {
  const configService = {
    config: { nodeEnv },
  } as unknown as ConfigService;
  return new AllExceptionsFilter(configService, pinoLogger as never);
}

describe('AllExceptionsFilter', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('maps AppError to its status, code and message', () => {
    const reply = createReply();
    makeFilter('production').catch(
      new NotFoundError('User', '42'),
      createHost(reply)
    );

    expect(reply.statusCode).toBe(404);
    expect(reply.body).toMatchObject({
      status: 'error',
      code: 'NOT_FOUND',
      message: "User with identifier '42' not found",
    });
  });

  it('maps ZodError to 400 with issue details', () => {
    const result = z.object({ name: z.string() }).safeParse({ name: 1 });
    const reply = createReply();
    makeFilter('production').catch(
      (result as { error: ZodError }).error,
      createHost(reply)
    );

    expect(reply.statusCode).toBe(400);
    expect(reply.body).toMatchObject({
      status: 'error',
      code: 'VALIDATION_ERROR',
      message: 'Validation error',
    });
    expect(
      (reply.body as { details: unknown[] }).details.length
    ).toBeGreaterThan(0);
  });

  it('maps HttpException with an array message to validation details', () => {
    const reply = createReply();
    makeFilter('production').catch(
      new BadRequestException(['name should not be empty']),
      createHost(reply)
    );

    expect(reply.statusCode).toBe(400);
    expect(reply.body).toMatchObject({ message: 'Validation error' });
    expect((reply.body as { details: unknown[] }).details).toEqual([
      'name should not be empty',
    ]);
  });

  it('hides message and stack for unknown errors in production', () => {
    const reply = createReply();
    makeFilter('production').catch(
      new Error('secret internal detail'),
      createHost(reply)
    );

    expect(reply.statusCode).toBe(500);
    expect(reply.body).toMatchObject({ message: 'Internal server error' });
    expect((reply.body as { stack?: string }).stack).toBeUndefined();
  });

  it('exposes message and stack for unknown errors in development', () => {
    const reply = createReply();
    makeFilter('development').catch(new Error('boom'), createHost(reply));

    expect(reply.statusCode).toBe(500);
    expect(reply.body).toMatchObject({ message: 'boom' });
    expect((reply.body as { stack?: string }).stack).toBeDefined();
  });

  it('logs auth failures (401) at warn with request context', () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const reply = createReply();
    makeFilter('production').catch(
      new UnauthorizedException(),
      createHost(reply)
    );

    expect(reply.statusCode).toBe(401);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]?.[0]).toContain(
      'Auth failure 401 GET /resource'
    );
    // The path only: no query string, no client IP.
    expect(warnSpy.mock.calls[0]?.[0]).not.toContain('planted-query-secret');
    expect(warnSpy.mock.calls[0]?.[0]).not.toContain('203.0.113.7');
  });

  it('logs server errors (500) at error level, through pino only — never through the plain NestJS Logger [MCP-NFR-OBS-0004]', () => {
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const pinoLogger = make_pino_logger();
    const reply = createReply();
    makeFilter('production', pinoLogger).catch(
      new Error('boom'),
      createHost(reply)
    );

    expect(errorSpy).not.toHaveBeenCalled();
    expect(pinoLogger.error).toHaveBeenCalledTimes(1);
  });

  it('logs exactly one failure line at error for a genuine 5xx fault, never a second ad hoc log call, never the raw exception message or stack [MCP-NFR-OBS-0004]', () => {
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const pinoLogger = make_pino_logger();
    const reply = createReply();
    const exception = new Error('secret internal detail');
    makeFilter('development', pinoLogger).catch(exception, createHost(reply));

    // Review round 1 fix: the pre-existing `this.logger.error(...)` call in
    // the same branch is gone — one failure line for one fault, never two.
    expect(errorSpy).not.toHaveBeenCalled();
    expect(pinoLogger.error).toHaveBeenCalledTimes(1);
    const [fields, event] = pinoLogger.error.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    // The failure line's safe message is pino's message argument.
    expect(event).toBe('Internal server error');
    expect(fields).toMatchObject({
      event: 'failure',
      error_class: 'Error',
    });
    const serialized = JSON.stringify(fields);
    expect(serialized).not.toContain('secret internal detail');
    expect(serialized).not.toContain('.ts:'); // no stack-frame text either
  });

  it('does not log a failure line for an anticipated AppError (404)', () => {
    const pinoLogger = make_pino_logger();
    const reply = createReply();
    makeFilter('production', pinoLogger).catch(
      new NotFoundError('User', '42'),
      createHost(reply)
    );

    expect(pinoLogger.error).not.toHaveBeenCalled();
  });

  it('maps an HttpException with a string response body', () => {
    const reply = createReply();
    makeFilter('production').catch(
      new HttpException('teapot refusal', 418),
      createHost(reply)
    );

    expect(reply.statusCode).toBe(418);
    expect(reply.body).toMatchObject({ message: 'teapot refusal' });
  });

  it('carries a custom code from an HttpException object body', () => {
    const reply = createReply();
    makeFilter('production').catch(
      new HttpException({ message: 'nope', code: 'CUSTOM_CODE' }, 400),
      createHost(reply)
    );

    expect(reply.statusCode).toBe(400);
    expect(reply.body).toMatchObject({ message: 'nope', code: 'CUSTOM_CODE' });
  });

  it('keeps the default message when an HttpException body is neither string nor object', () => {
    const reply = createReply();
    // Not constructible through the public HttpException types, but guarded
    // against anyway — the filter must never crash on a malformed exception.
    makeFilter('production').catch(
      new HttpException(42 as unknown as Record<string, unknown>, 400),
      createHost(reply)
    );

    expect(reply.statusCode).toBe(400);
    expect(reply.body).toMatchObject({ message: 'Internal server error' });
  });

  it('falls back to the exception message when the object body has none', () => {
    const reply = createReply();
    makeFilter('production').catch(
      new HttpException({ statusCode: 400 }, 400),
      createHost(reply)
    );

    expect(reply.statusCode).toBe(400);
    expect(reply.body).toMatchObject({ message: 'Http Exception' });
  });

  it('logs forbidden responses (403) at warn (OWASP A09)', () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const reply = createReply();
    makeFilter('production').catch(
      new ForbiddenError('no access'),
      createHost(reply)
    );

    expect(reply.statusCode).toBe(403);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]?.[0]).toContain(
      'Auth failure 403 GET /resource'
    );
  });

  it('handles non-Error throwables with a generic 500, logged once through pino', () => {
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const pinoLogger = make_pino_logger();
    const reply = createReply();
    makeFilter('production', pinoLogger).catch(
      'a thrown string',
      createHost(reply)
    );

    expect(reply.statusCode).toBe(500);
    expect(reply.body).toMatchObject({ message: 'Internal server error' });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(pinoLogger.error).toHaveBeenCalledTimes(1);
    const [fields] = pinoLogger.error.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(fields).toMatchObject({ error_class: 'UnknownError' });
  });
});
