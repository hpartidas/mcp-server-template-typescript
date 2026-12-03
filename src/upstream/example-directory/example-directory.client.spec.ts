import type { PinoLogger } from 'nestjs-pino';

import { run_with_trace_context } from '@/common/observability/trace-context';
import { type ConfigService } from '@/config/config.service';

import {
  UpstreamHttpClient,
  type UpstreamTransport,
} from '@/upstream/upstream-http.client';

import { mint_verified_caller } from '@/mcp/auth/verified-caller.fixture';
import type { VerifiedCaller } from '@/mcp/auth/verified-caller';

import {
  CALLER_KIND_HEADER,
  CALLER_SUBJECT_HEADER,
  CALLER_TENANT_HEADER,
  ExampleDirectoryClient,
  UpstreamError,
} from './example-directory.client';

let caller: VerifiedCaller;

beforeAll(async () => {
  caller = await mint_verified_caller({ subject: 'user-a' });
});

function make_config(): ConfigService {
  return {
    config: {
      upstreamBaseUrl: 'https://upstream.example.test',
      upstreamApiKey: 'test-key',
      upstreamTimeoutMs: 1000,
      nodeEnv: 'test',
    },
  } as unknown as ConfigService;
}

function make_logger(): PinoLogger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as PinoLogger;
}

function json_response(
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

/** A stub network transport for the real UpstreamHttpClient, so the
 * example client runs through the real call logger, timeout and redirect
 * handling. */
class StubTransport {
  responses: (Response | Error)[] = [];
  calls = 0;
  requests: [URL, RequestInit][] = [];

  readonly send: UpstreamTransport = (url, init) => {
    this.requests.push([url, init]);
    const next = this.responses[this.calls];
    this.calls += 1;
    if (next === undefined) {
      throw new Error('no more stubbed responses');
    }
    if (next instanceof Error) {
      return Promise.reject(next);
    }
    return Promise.resolve(next);
  };
}

/** Never answers; rejects only when the request's signal aborts. */
const hanging_transport: UpstreamTransport = (_url, init) =>
  new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
  });

function make_client(
  logger: PinoLogger = make_logger(),
  config: ConfigService = make_config()
): { client: ExampleDirectoryClient; http: StubTransport } {
  const http = new StubTransport();
  return {
    client: new ExampleDirectoryClient(
      config,
      new UpstreamHttpClient(config, logger, http.send)
    ),
    http,
  };
}

describe('ExampleDirectoryClient', () => {
  it('returns the matched item on a 200 with a valid body', async () => {
    const { client, http } = make_client();
    http.responses = [
      json_response(200, { item: { id: 'd-1', name: 'n', description: 'd' } }),
    ];

    await expect(client.lookup(caller, 'q')).resolves.toEqual({
      id: 'd-1',
      name: 'n',
      description: 'd',
    });
    expect(http.calls).toBe(1);
  });

  it('returns null when the upstream reports no match', async () => {
    const { client, http } = make_client();
    http.responses = [json_response(200, { item: null })];

    await expect(client.lookup(caller, 'q')).resolves.toBeNull();
  });

  it('throws UpstreamError on a non-retryable failure status, with no retry', async () => {
    const { client, http } = make_client();
    http.responses = [json_response(401, { error: 'nope' })];

    await expect(client.lookup(caller, 'q')).rejects.toBeInstanceOf(
      UpstreamError
    );
    expect(http.calls).toBe(1);
  });

  it('throws UpstreamError when the body fails schema validation', async () => {
    const { client, http } = make_client();
    http.responses = [json_response(200, { unexpected: true })];

    await expect(client.lookup(caller, 'q')).rejects.toBeInstanceOf(
      UpstreamError
    );
  });

  it('throws UpstreamError on a network failure, with no retry', async () => {
    const { client, http } = make_client();
    http.responses = [new Error('ECONNRESET')];

    await expect(client.lookup(caller, 'q')).rejects.toBeInstanceOf(
      UpstreamError
    );
    expect(http.calls).toBe(1);
  });

  it('retries once on 429, honoring Retry-After, and succeeds', async () => {
    const { client, http } = make_client();
    http.responses = [
      json_response(429, {}, { 'retry-after': '0' }),
      json_response(200, { item: null }),
    ];

    await expect(client.lookup(caller, 'q')).resolves.toBeNull();
    expect(http.calls).toBe(2);
  });

  it('retries once on a 5xx with no Retry-After (default backoff) and still fails on the second attempt', async () => {
    const { client, http } = make_client();
    http.responses = [json_response(503, {}), json_response(503, {})];

    await expect(client.lookup(caller, 'q')).rejects.toBeInstanceOf(
      UpstreamError
    );
    expect(http.calls).toBe(2);
  });

  it('maps a network failure on the retry attempt to UpstreamError', async () => {
    const { client, http } = make_client();
    http.responses = [
      json_response(429, {}, { 'retry-after': '0' }),
      new Error('ECONNRESET'),
    ];

    await expect(client.lookup(caller, 'q')).rejects.toBeInstanceOf(
      UpstreamError
    );
    expect(http.calls).toBe(2);
  });

  it('ignores a non-numeric Retry-After and falls back to the default backoff', async () => {
    const { client, http } = make_client();
    http.responses = [
      json_response(429, {}, { 'retry-after': 'not-a-number' }),
      json_response(200, { item: null }),
    ];

    await expect(client.lookup(caller, 'q')).resolves.toBeNull();
  });

  it('aborts the in-flight request when the configured timeout elapses', async () => {
    jest.useFakeTimers();
    const config = make_config();
    const client = new ExampleDirectoryClient(
      config,
      new UpstreamHttpClient(config, make_logger(), hanging_transport)
    );

    const promise = client.lookup(caller, 'q');
    jest.advanceTimersByTime(1000);

    await expect(promise).rejects.toBeInstanceOf(UpstreamError);
    jest.useRealTimers();
  });

  it('sends a GET with its own Bearer credential and no caller token', async () => {
    const { client, http } = make_client();
    http.responses = [json_response(200, { item: null })];

    await client.lookup(caller, 'q');

    const [, init] = http.requests[0] as [URL, RequestInit];
    expect(init).toMatchObject({
      method: 'GET',
      headers: {
        Authorization: 'Bearer test-key',
        Accept: 'application/json',
      },
    });
  });

  it('rethrows an error that is neither a transport failure nor a retryable one unchanged', async () => {
    const config = make_config();
    const planted = new TypeError('bug in the handler');
    const http = {
      send: jest.fn().mockRejectedValue(planted),
    } as unknown as UpstreamHttpClient;
    const client = new ExampleDirectoryClient(config, http);

    await expect(client.lookup(caller, 'q')).rejects.toBe(planted);
  });

  it('builds the request URL from the configured base URL and query', async () => {
    const { client, http } = make_client();
    http.responses = [json_response(200, { item: null })];

    await client.lookup(caller, 'hello world');

    const [url] = http.requests[0] as [URL, RequestInit];
    expect(url.pathname).toBe('/lookup');
    expect(url.searchParams.get('query')).toBe('hello world');
  });

  describe('SSRF [MCP-NFR-SEC-0012]', () => {
    it('a lookup argument aimed at cloud metadata stays encoded in the query, never the host or path', async () => {
      const { client, http } = make_client();
      http.responses = [json_response(200, { item: null })];

      await client.lookup(caller, 'http://169.254.169.254/latest/meta-data');

      const [url] = http.requests[0] as [URL, RequestInit];
      expect(url.host).toBe('upstream.example.test');
      expect(url.pathname).toBe('/lookup');
      expect(url.searchParams.get('query')).toBe(
        'http://169.254.169.254/latest/meta-data'
      );
    });

    it('sends the request with redirect: "manual", never the runtime default of following one', async () => {
      const { client, http } = make_client();
      http.responses = [json_response(200, { item: null })];

      await client.lookup(caller, 'q');

      const [, init] = http.requests[0] as [URL, RequestInit];
      expect(init.redirect).toBe('manual');
    });

    it('does not follow a redirect to an internal address — treats it as a safe upstream error', async () => {
      const { client, http } = make_client();
      http.responses = [
        new Response(null, {
          status: 302,
          headers: { location: 'http://127.0.0.1:5432/' },
        }),
      ];

      await expect(client.lookup(caller, 'q')).rejects.toBeInstanceOf(
        UpstreamError
      );
      // No retry on a redirect — it is not in the retryable-status set.
      expect(http.calls).toBe(1);
    });
  });

  describe('call.start/call.end structured logging [MCP-NFR-OBS-0003]', () => {
    function pairs(logger: PinoLogger): {
      starts: [Record<string, unknown>, string][];
      ends: [Record<string, unknown>, string][];
    } {
      // Merge the three level-scoped mocks back into ONE chronological
      // sequence via jest's invocationCallOrder — a retry's attempt 1
      // (rate_limited → warn) and attempt 2 (ok → info) land in DIFFERENT
      // mocks, so simply concatenating info/warn/error would reorder them.
      type Entry = {
        order: number;
        fields: Record<string, unknown>;
        event: string;
      };
      const entries: Entry[] = [];
      for (const level of ['info', 'warn', 'error'] as const) {
        const mock = logger[level] as jest.Mock;
        mock.mock.calls.forEach((call, i) => {
          const [fields, event] = call as [Record<string, unknown>, string];
          entries.push({
            order: mock.mock.invocationCallOrder[i] as number,
            fields,
            event,
          });
        });
      }
      entries.sort((a, b) => a.order - b.order);
      const all = entries.map(
        (e) => [e.fields, e.event] as [Record<string, unknown>, string]
      );
      return {
        starts: all.filter(([, event]) => event === 'call.start'),
        ends: all.filter(([, event]) => event === 'call.end'),
      };
    }

    it('logs one call.start and one call.end with target, operation, attempt and a shared call_id and trace id on success', async () => {
      const logger = make_logger();
      const { client, http } = make_client(logger);
      http.responses = [json_response(200, { item: null })];
      const traceId = 'a'.repeat(32);

      await run_with_trace_context(traceId, () => client.lookup(caller, 'q'));

      const { starts, ends } = pairs(logger);
      expect(starts).toHaveLength(1);
      expect(ends).toHaveLength(1);
      const [startFields] = starts[0] as [Record<string, unknown>, string];
      const [endFields, endEvent] = ends[0] as [
        Record<string, unknown>,
        string,
      ];
      expect(endEvent).toBe('call.end');
      expect(startFields).toMatchObject({
        target: 'example-directory',
        operation: 'GET /lookup',
        attempt: 1,
        trace_id: traceId,
      });
      expect(endFields).toMatchObject({
        target: 'example-directory',
        operation: 'GET /lookup',
        attempt: 1,
        trace_id: traceId,
        outcome: 'ok',
        status: 200,
      });
      expect(startFields['call_id']).toBe(endFields['call_id']);
      expect(typeof endFields['duration_ms']).toBe('number');
    });

    it('a trace id is always assigned, even outside any request context', async () => {
      const logger = make_logger();
      const { client, http } = make_client(logger);
      http.responses = [json_response(200, { item: null })];

      await client.lookup(caller, 'q');

      const { starts } = pairs(logger);
      expect(typeof starts[0]?.[0]['trace_id']).toBe('string');
    });

    it('logs one pair per attempt on a retry — attempt 1 (rate_limited, warn) then attempt 2 (ok, info), same trace id and DIFFERENT call_id on both', async () => {
      const logger = make_logger();
      const { client, http } = make_client(logger);
      http.responses = [
        json_response(429, {}, { 'retry-after': '0' }),
        json_response(200, { item: null }),
      ];
      const traceId = 'b'.repeat(32);

      await run_with_trace_context(traceId, () => client.lookup(caller, 'q'));

      const { starts, ends } = pairs(logger);
      expect(starts).toHaveLength(2);
      expect(ends).toHaveLength(2);
      expect(starts[0]?.[0]).toMatchObject({ attempt: 1, trace_id: traceId });
      expect(starts[1]?.[0]).toMatchObject({ attempt: 2, trace_id: traceId });
      expect(ends[0]?.[0]).toMatchObject({
        attempt: 1,
        status: 429,
        outcome: 'rate_limited',
        trace_id: traceId,
      });
      expect(ends[1]?.[0]).toMatchObject({
        attempt: 2,
        status: 200,
        outcome: 'ok',
        trace_id: traceId,
      });
      expect(ends[0]?.[0]['call_id']).not.toBe(ends[1]?.[0]['call_id']);
      // rate_limited (429) is an expected rejection — warn, not error.
      expect(logger.warn).toHaveBeenCalledTimes(1);
    });

    it('a 429 on the final attempt is a failure after retries: warn on attempt 1, error on attempt 2', async () => {
      const logger = make_logger();
      const { client, http } = make_client(logger);
      http.responses = [
        json_response(429, {}, { 'retry-after': '0' }),
        json_response(429, {}, { 'retry-after': '0' }),
      ];

      await expect(client.lookup(caller, 'q')).rejects.toBeInstanceOf(
        UpstreamError
      );

      const { ends } = pairs(logger);
      expect(ends.map((e) => e[0]['outcome'])).toEqual([
        'rate_limited',
        'rate_limited',
      ]);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledTimes(1);
      const [errorFields] = (logger.error as jest.Mock).mock.calls[0] as [
        Record<string, unknown>,
      ];
      expect(errorFields).toMatchObject({ attempt: 2, status: 429 });
    });

    it('logs outcome timeout at error when the in-flight request is aborted by the configured timeout', async () => {
      jest.useFakeTimers();
      const logger = make_logger();
      const config = make_config();
      const client = new ExampleDirectoryClient(
        config,
        new UpstreamHttpClient(config, logger, hanging_transport)
      );

      const promise = client.lookup(caller, 'q');
      jest.advanceTimersByTime(1000);
      await expect(promise).rejects.toBeInstanceOf(UpstreamError);
      jest.useRealTimers();

      const { ends } = pairs(logger);
      expect(ends[0]?.[0]).toMatchObject({ outcome: 'timeout' });
      expect(ends[0]?.[0]).not.toHaveProperty('status');
      expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it('logs outcome invalid_response at error for a redirect', async () => {
      const logger = make_logger();
      const { client, http } = make_client(logger);
      http.responses = [
        new Response(null, {
          status: 302,
          headers: { location: 'http://127.0.0.1:5432/' },
        }),
      ];

      await expect(client.lookup(caller, 'q')).rejects.toBeInstanceOf(
        UpstreamError
      );

      const { ends } = pairs(logger);
      expect(ends[0]?.[0]).toMatchObject({
        outcome: 'invalid_response',
        status: 302,
        error_category: 'unexpected_redirect',
      });
      expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it('logs outcome invalid_response at error for a schema validation failure', async () => {
      const logger = make_logger();
      const { client, http } = make_client(logger);
      http.responses = [json_response(200, { unexpected: true })];

      await expect(client.lookup(caller, 'q')).rejects.toBeInstanceOf(
        UpstreamError
      );

      const { ends } = pairs(logger);
      expect(ends[0]?.[0]).toMatchObject({
        outcome: 'invalid_response',
        error_category: 'schema_validation',
      });
    });

    it('logs outcome error with errorCategory network_error on a non-timeout network failure, with no status', async () => {
      const logger = make_logger();
      const { client, http } = make_client(logger);
      http.responses = [new Error('ECONNRESET')];

      await expect(client.lookup(caller, 'q')).rejects.toBeInstanceOf(
        UpstreamError
      );

      const { ends } = pairs(logger);
      expect(ends[0]?.[0]).toMatchObject({
        outcome: 'error',
        error_category: 'network_error',
      });
      expect(ends[0]?.[0]).not.toHaveProperty('status');
    });

    it('call.start is logged at info, never debug, in every environment', async () => {
      const debugLogger = {
        ...make_logger(),
        debug: jest.fn(),
      } as unknown as PinoLogger & { debug: jest.Mock; info: jest.Mock };
      const { client, http } = make_client(debugLogger);
      http.responses = [json_response(200, { item: null })];

      await client.lookup(caller, 'q');

      expect(debugLogger.debug).not.toHaveBeenCalled();
      expect(debugLogger.info.mock.calls.map((c: unknown[]) => c[1])).toEqual([
        'call.start',
        'call.end',
      ]);
    });
  });

  describe('verified caller upstream [MCP-FR-0011]', () => {
    function sent_headers(http: {
      requests: [URL, RequestInit][];
    }): Record<string, string> {
      const [, init] = http.requests[0] as [URL, RequestInit];
      return init.headers as Record<string, string>;
    }

    it('names the caller subject and kind beside the server credential, never the caller token', async () => {
      const { client, http } = make_client();
      http.responses = [json_response(200, { item: null })];

      await client.lookup(caller, 'q');

      const headers = sent_headers(http);
      expect(headers[CALLER_SUBJECT_HEADER]).toBe('user-a');
      expect(headers[CALLER_KIND_HEADER]).toBe('user');
      expect(headers[CALLER_TENANT_HEADER]).toBeUndefined();
      expect(headers['Authorization']).toBe('Bearer test-key');
    });

    it('names the tenant when the caller has one, and client for a machine token with sub=client_id', async () => {
      const tenant_caller = await mint_verified_caller({
        subject: 'user-b',
        tenant: 'org-1',
      });
      const machine = await mint_verified_caller({
        subject: 'alice',
        client_id: 'alice',
      });
      const first = make_client();
      first.http.responses = [json_response(200, { item: null })];
      const second = make_client();
      second.http.responses = [json_response(200, { item: null })];

      await first.client.lookup(tenant_caller, 'q');
      await second.client.lookup(machine, 'q');

      expect(sent_headers(first.http)[CALLER_TENANT_HEADER]).toBe('org-1');
      expect(sent_headers(first.http)[CALLER_KIND_HEADER]).toBe('user');
      expect(sent_headers(second.http)[CALLER_KIND_HEADER]).toBe('client');
      expect(sent_headers(second.http)[CALLER_SUBJECT_HEADER]).toBe('alice');
    });

    it('refuses a caller that was not built by the auth module (a cast past the type checker), before any request', async () => {
      const { client, http } = make_client();
      http.responses = [json_response(200, { item: null })];
      const forged = {
        subject: 'victim',
        scopes: [],
      } as unknown as VerifiedCaller;

      await expect(client.lookup(forged, 'q')).rejects.toBeInstanceOf(
        UpstreamError
      );
      expect(http.calls).toBe(0);
    });
  });
});
