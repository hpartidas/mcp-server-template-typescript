import type { PinoLogger } from 'nestjs-pino';

import { run_with_trace_context } from '@/common/observability/trace-context';
import type { ConfigService } from '@/config/config.service';
import { InvalidTraceIdError } from '@/mcp/observability/trace-id';

import {
  UpstreamHttpClient,
  UpstreamTransportError,
  UpstreamTransportInProductionError,
  type UpstreamHttpRequest,
  type UpstreamTransport,
} from './upstream-http.client';

type MockLogger = PinoLogger & {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
};

function make_config(
  nodeEnv: 'development' | 'production' | 'test' = 'test'
): ConfigService {
  return { config: { nodeEnv } } as unknown as ConfigService;
}

function make_logger(): MockLogger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as MockLogger;
}

function make_request(
  overrides: Partial<UpstreamHttpRequest> = {}
): UpstreamHttpRequest {
  return {
    target: 'probe',
    operation: 'GET /probe',
    attempt: 1,
    finalAttempt: true,
    method: 'GET',
    url: new URL('https://upstream.example.test/probe'),
    headers: { Authorization: 'Bearer the-api-key' },
    timeoutMs: 1000,
    ...overrides,
  };
}

function spy_fetch(response: Response): jest.SpyInstance {
  return jest.spyOn(globalThis, 'fetch').mockResolvedValue(response);
}

function sent_headers(spy: jest.SpyInstance): Record<string, string> {
  const [, init] = spy.mock.calls[0] as [URL, RequestInit];
  return init.headers as Record<string, string>;
}

const read_status = (
  response: Response,
  report: (r: { outcome: 'ok'; status: number }) => void
): Promise<number> => {
  report({ outcome: 'ok', status: response.status });
  return Promise.resolve(response.status);
};

const TRACEPARENT_RE = /^00-([0-9a-f]{32})-[0-9a-f]{16}-01$/;

describe('UpstreamHttpClient', () => {
  it('sends through the real global fetch with the caller headers, redirect: "manual" and an abort signal', async () => {
    const fetchSpy = spy_fetch(new Response(null, { status: 204 }));
    const http = new UpstreamHttpClient(make_config(), make_logger());

    await expect(http.send(make_request(), read_status)).resolves.toBe(204);

    expect(fetchSpy).toHaveBeenCalledWith(
      new URL('https://upstream.example.test/probe'),
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          Authorization: 'Bearer the-api-key',
        }),
        redirect: 'manual',
        signal: expect.any(AbortSignal),
      })
    );
    const [, init] = fetchSpy.mock.calls[0] as [URL, RequestInit];
    expect(init).not.toHaveProperty('body');
  });

  it('passes a request body through when one is given', async () => {
    const fetchSpy = spy_fetch(new Response(null, { status: 201 }));
    const http = new UpstreamHttpClient(make_config(), make_logger());

    await http.send(
      make_request({ method: 'POST', body: '{"a":1}' }),
      read_status
    );

    const [, init] = fetchSpy.mock.calls[0] as [URL, RequestInit];
    expect(init).toMatchObject({ method: 'POST', body: '{"a":1}' });
  });

  it('sends through a bound transport outside production', async () => {
    const transport: UpstreamTransport = jest
      .fn()
      .mockResolvedValue(new Response(null, { status: 200 }));
    const http = new UpstreamHttpClient(
      make_config('development'),
      make_logger(),
      transport
    );

    await expect(http.send(make_request(), read_status)).resolves.toBe(200);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('fails construction when a transport is bound in production', () => {
    const transport: UpstreamTransport = jest.fn();
    expect(
      () =>
        new UpstreamHttpClient(
          make_config('production'),
          make_logger(),
          transport
        )
    ).toThrow(UpstreamTransportInProductionError);
  });

  it('fails construction when process.env.NODE_ENV is production, even with a config that says otherwise', () => {
    const previous = process.env['NODE_ENV'];
    process.env['NODE_ENV'] = 'production';
    try {
      const transport: UpstreamTransport = jest.fn();
      expect(
        () =>
          new UpstreamHttpClient(make_config('test'), make_logger(), transport)
      ).toThrow(UpstreamTransportInProductionError);
    } finally {
      process.env['NODE_ENV'] = previous;
    }
  });

  it('builds in production when no transport is bound', () => {
    expect(
      new UpstreamHttpClient(make_config('production'), make_logger())
    ).toBeInstanceOf(UpstreamHttpClient);
  });

  it('logs one call.start and one call.end pair around the attempt [MCP-NFR-OBS-0003]', async () => {
    spy_fetch(new Response(null, { status: 200 }));
    const logger = make_logger();
    const http = new UpstreamHttpClient(make_config(), logger);

    await http.send(make_request({ attempt: 2 }), read_status);

    expect(logger.info).toHaveBeenCalledTimes(2);
    const [startFields, startEvent] = logger.info.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    const [endFields, endEvent] = logger.info.mock.calls[1] as [
      Record<string, unknown>,
      string,
    ];
    expect(startEvent).toBe('call.start');
    expect(endEvent).toBe('call.end');
    expect(startFields).toMatchObject({
      target: 'probe',
      operation: 'GET /probe',
      attempt: 2,
    });
    expect(endFields).toMatchObject({ outcome: 'ok', status: 200 });
    expect(startFields['call_id']).toBe(endFields['call_id']);
  });

  it('maps a network failure to UpstreamTransportError network_error, logged as outcome error', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new TypeError('fetch failed'));
    const logger = make_logger();
    const http = new UpstreamHttpClient(make_config(), logger);

    const failure = http.send(make_request(), read_status);

    await expect(failure).rejects.toBeInstanceOf(UpstreamTransportError);
    await expect(failure).rejects.toMatchObject({ failure: 'network_error' });
    const [endFields] = logger.error.mock.calls[0] as [Record<string, unknown>];
    expect(endFields).toMatchObject({
      outcome: 'error',
      error_category: 'network_error',
    });
  });

  it('maps a 3xx to UpstreamTransportError unexpected_redirect without calling the handler [MCP-NFR-SEC-0012]', async () => {
    spy_fetch(
      new Response(null, {
        status: 302,
        headers: { location: 'http://127.0.0.1:5432/' },
      })
    );
    const handler = jest.fn();
    const http = new UpstreamHttpClient(make_config(), make_logger());

    await expect(http.send(make_request(), handler)).rejects.toMatchObject({
      failure: 'unexpected_redirect',
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('refuses a response marked redirected, whatever the transport returned [MCP-NFR-SEC-0012]', async () => {
    const followed = new Response(null, { status: 200 });
    Object.defineProperty(followed, 'redirected', { value: true });
    const handler = jest.fn();
    const http = new UpstreamHttpClient(make_config(), make_logger(), () =>
      Promise.resolve(followed)
    );

    await expect(http.send(make_request(), handler)).rejects.toMatchObject({
      failure: 'unexpected_redirect',
    });
    expect(handler).not.toHaveBeenCalled();
  });

  describe('traceparent propagation [ADR-MCP-0011]', () => {
    it('sends traceparent carrying the request-scoped trace id', async () => {
      const fetchSpy = spy_fetch(new Response(null, { status: 200 }));
      const http = new UpstreamHttpClient(make_config(), make_logger());
      const traceId = 'a'.repeat(32);

      await run_with_trace_context(traceId, () =>
        http.send(make_request(), read_status)
      );

      expect(sent_headers(fetchSpy)['traceparent']).toMatch(
        new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`)
      );
    });

    it('outside any request context still sends traceparent, with the same trace id as the call lines', async () => {
      const fetchSpy = spy_fetch(new Response(null, { status: 200 }));
      const logger = make_logger();
      const http = new UpstreamHttpClient(make_config(), logger);

      await http.send(make_request(), read_status);

      const match = TRACEPARENT_RE.exec(
        sent_headers(fetchSpy)['traceparent'] ?? ''
      );
      expect(match).not.toBeNull();
      const [startFields] = logger.info.mock.calls[0] as [
        Record<string, unknown>,
      ];
      expect(startFields['trace_id']).toBe(match?.[1]);
    });

    it('rejects a request context whose trace id is not W3C-shaped, logging the call as an error', async () => {
      spy_fetch(new Response(null, { status: 200 }));
      const logger = make_logger();
      const http = new UpstreamHttpClient(make_config(), logger);

      await expect(
        run_with_trace_context('not-32-hex', () =>
          http.send(make_request(), read_status)
        )
      ).rejects.toBeInstanceOf(InvalidTraceIdError);
      expect(logger.error).toHaveBeenCalledTimes(1);
    });
  });
});
