import { Test } from '@nestjs/testing';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PinoLogger } from 'nestjs-pino';
import pino from 'pino';

import {
  AppModule,
  buildPinoHttpOptions,
  isPrettyTransportResolvable,
  redact_sensitive_keys,
  resolve_log_level,
  resolve_trace_id,
  trace_id_on_completion,
} from './app.module';
import { with_call_logging } from './common/observability/call-logger';
import {
  safe_log_name,
  serialize_request,
  serialize_response,
} from './common/observability/log-request-fields';
import {
  record_trace_id,
  resolve_request_id,
} from './mcp/observability/trace-id';
import { ConfigService } from './config/config.service';
import { PrismaService } from './prisma/prisma.service';

function make_request(
  headers: Record<string, string | string[] | undefined>
): IncomingMessage {
  return { headers } as unknown as IncomingMessage;
}

describe('isPrettyTransportResolvable', () => {
  it('returns true when pino-pretty resolves (default resolver, dep installed)', () => {
    expect(isPrettyTransportResolvable()).toBe(true);
  });

  it('returns false when the resolver throws (dep pruned from the image)', () => {
    const throwingResolve = (): string => {
      throw new Error('Cannot find module pino-pretty');
    };

    expect(isPrettyTransportResolvable(throwingResolve)).toBe(false);
  });
});

describe('buildPinoHttpOptions', () => {
  it('uses info level and no pretty transport in production', () => {
    const options = buildPinoHttpOptions('production');

    expect(options.level).toBe('info');
    expect(options).not.toHaveProperty('transport');
  });

  it('uses debug level with the pino-pretty transport in development when resolvable', () => {
    const options = buildPinoHttpOptions('development', true);

    expect(options.level).toBe('debug');
    expect(options.transport).toMatchObject({ target: 'pino-pretty' });
  });

  it('falls back to plain JSON (no transport) in development when pino-pretty is not resolvable', () => {
    const options = buildPinoHttpOptions('development', false);

    expect(options.level).toBe('debug');
    expect(options).not.toHaveProperty('transport');
  });

  it('uses debug level without a transport in test', () => {
    const options = buildPinoHttpOptions('test');

    expect(options.level).toBe('debug');
    expect(options).not.toHaveProperty('transport');
  });

  it('always redacts credentials (OWASP A09)', () => {
    expect(buildPinoHttpOptions('production').redact).toEqual([
      'req.headers.authorization',
      'req.headers.cookie',
    ]);
  });

  it('sets base fields service/environment/release, plus pid/hostname [ADR-MCP-0011]', () => {
    const options = buildPinoHttpOptions('production') as {
      base?: Record<string, unknown>;
    };
    expect(options.base).toMatchObject({
      service: 'mcp-server-template-typescript',
      environment: 'production',
      release: '0.1.0',
    });
    expect(options.base?.['pid']).toEqual(expect.any(Number));
    expect(options.base?.['hostname']).toEqual(expect.any(String));
  });

  it('labels the request id field trace_id [ADR-MCP-0011]', () => {
    const options = buildPinoHttpOptions('production');
    expect(options.customAttributeKeys).toEqual({ reqId: 'trace_id' });
    expect(options.genReqId).toBe(resolve_trace_id);
  });
});

describe('resolve_trace_id [ADR-MCP-0011]', () => {
  it('extracts the 32-hex trace id from a valid traceparent header', () => {
    const req = make_request({
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
    });
    expect(resolve_trace_id(req)).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
  });

  it('uses an x-request-id that is itself a W3C trace id when traceparent is absent', () => {
    const req = make_request({ 'x-request-id': 'b'.repeat(32) });
    expect(resolve_trace_id(req)).toBe('b'.repeat(32));
  });

  it('uses the first value when a header repeats (array-valued)', () => {
    const req = make_request({
      'x-request-id': ['c'.repeat(32), 'd'.repeat(32)],
    });
    expect(resolve_trace_id(req)).toBe('c'.repeat(32));
  });

  it('falls back to a W3C x-request-id when traceparent is malformed', () => {
    const req = make_request({
      traceparent: 'not-a-valid-traceparent',
      'x-request-id': 'e'.repeat(32),
    });
    expect(resolve_trace_id(req)).toBe('e'.repeat(32));
  });

  it('drops an x-request-id that is not a W3C trace id and generates a W3C id instead', () => {
    const req = make_request({ 'x-request-id': 'client-supplied-id-123' });
    const id = resolve_trace_id(req);
    expect(id).not.toBe('client-supplied-id-123');
    expect(id).toMatch(/^[0-9a-f]{32}$/);
  });

  it('rejects an all-zero traceparent trace id, the W3C invalid value', () => {
    const req = make_request({
      traceparent: `00-${'0'.repeat(32)}-00f067aa0ba902b7-01`,
    });
    const id = resolve_trace_id(req);
    expect(id).not.toBe('0'.repeat(32));
    expect(id).toMatch(/^[0-9a-f]{32}$/);
  });

  it('generates a random W3C trace id when neither header is present', () => {
    const req = make_request({});
    const first = resolve_trace_id(req);
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(resolve_trace_id(req)).not.toBe(first);
  });
});

describe('resolve_log_level [ADR-MCP-0011 MCP-NFR-OBS-0002]', () => {
  function make_res(statusCode: number): { statusCode: number } {
    return { statusCode };
  }

  it.each([401, 403, 405, 429])(
    'logs an expected rejection (%i) at warn, never error',
    (statusCode) => {
      const req = make_request({});
      expect(
        resolve_log_level(
          req,
          make_res(statusCode) as unknown as Parameters<
            typeof resolve_log_level
          >[1]
        )
      ).toBe('warn');
    }
  );

  it('logs a genuine fault (5xx) at error', () => {
    const req = make_request({});
    expect(
      resolve_log_level(
        req,
        make_res(500) as unknown as Parameters<typeof resolve_log_level>[1]
      )
    ).toBe('error');
  });

  it('logs at error when an error object is attached, regardless of status', () => {
    const req = make_request({});
    expect(
      resolve_log_level(
        req,
        make_res(200) as unknown as Parameters<typeof resolve_log_level>[1],
        new Error('unexpected')
      )
    ).toBe('error');
  });

  it('logs an ordinary success at the default level (info)', () => {
    const req = make_request({});
    expect(
      resolve_log_level(
        req,
        make_res(200) as unknown as Parameters<typeof resolve_log_level>[1]
      )
    ).toBe('info');
  });
});

describe('redact_sensitive_keys [ADR-MCP-0011 MCP-NFR-SEC-0010]', () => {
  it.each([
    'token',
    'access_token',
    'password',
    'secret',
    'requestState',
    'inputResponses',
    'apiKey',
    'api_key',
    'x-api-key',
  ])('redacts a top-level "%s" key', (key) => {
    const result = redact_sensitive_keys({
      [key]: 'super-secret-value',
    }) as Record<string, unknown>;
    expect(result[key]).toBe('[Redacted]');
  });

  it('redacts a sensitive key nested arbitrarily deep', () => {
    const result = redact_sensitive_keys({
      a: { b: { c: { token: 'deep-secret' } } },
    }) as { a: { b: { c: { token: string } } } };
    expect(result.a.b.c.token).toBe('[Redacted]');
  });

  it('redacts a sensitive key inside an array element', () => {
    const result = redact_sensitive_keys({
      items: [{ secret: 'array-secret' }],
    }) as { items: Array<{ secret: string }> };
    expect(result.items[0]?.secret).toBe('[Redacted]');
  });

  it('leaves non-sensitive fields untouched (positive control)', () => {
    const result = redact_sensitive_keys({
      mcp_method: 'tools/call',
      nested: { outcome: 'ok' },
    }) as { mcp_method: string; nested: { outcome: string } };
    expect(result.mcp_method).toBe('tools/call');
    expect(result.nested.outcome).toBe('ok');
  });

  it('is case-insensitive on the key name', () => {
    const result = redact_sensitive_keys({ ACCESS_TOKEN: 'x' }) as Record<
      string,
      unknown
    >;
    expect(result['ACCESS_TOKEN']).toBe('[Redacted]');
  });

  it('passes primitives and null through unchanged', () => {
    expect(redact_sensitive_keys('plain string')).toBe('plain string');
    expect(redact_sensitive_keys(42)).toBe(42);
    expect(redact_sensitive_keys(null)).toBeNull();
  });
});

describe('AppModule', () => {
  it('compiles the full module graph (config, logger, throttler, MCP, features)', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      // Infrastructure clients are mocked so compiling opens no connections.
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();

    expect(moduleRef.get(ConfigService)).toBeInstanceOf(ConfigService);

    await moduleRef.close();
  });
});

describe('production logger writes the boundary call lines [MCP-NFR-OBS-0003]', () => {
  it('a real pino logger at the production level writes call.start and call.end, both at info, with the ADR base field names', async () => {
    const lines: Record<string, unknown>[] = [];
    const stream = {
      write: (chunk: string): void => {
        lines.push(JSON.parse(chunk) as Record<string, unknown>);
      },
    };
    const options = buildPinoHttpOptions('production', false);
    const logger = pino(
      {
        // Fallbacks only satisfy the types; the assertions below fail if
        // the real options leave any of these unset.
        level: options.level ?? 'silent',
        messageKey: options.messageKey ?? 'msg',
        timestamp: options.timestamp ?? false,
      },
      stream
    );

    await with_call_logging(
      { pinoLogger: logger as unknown as PinoLogger },
      { target: 'probe', operation: 'GET /probe' },
      async (report) => {
        await Promise.resolve();
        report({ outcome: 'ok', status: 200 });
      }
    );

    expect(options.level).toBe('info');
    expect(lines.map((l) => l['event'])).toEqual(['call.start', 'call.end']);
    for (const line of lines) {
      expect(line['level']).toBe(30);
      expect(line['message']).toBe(line['event']);
      expect(typeof line['timestamp']).toBe('string');
      expect(line).not.toHaveProperty('msg');
      expect(line).not.toHaveProperty('time');
    }
  });
});

/** What the /mcp hook does: resolve the trace id, then the request id. */
function request_id_of(req: IncomingMessage): string | undefined {
  return resolve_request_id(req, resolve_trace_id(req));
}

describe('resolve_request_id [MCP-NFR-OBS-0005]', () => {
  it('does not also log a W3C-shaped x-request-id as request_id when it became the trace id', () => {
    const req = make_request({ 'x-request-id': 'b'.repeat(32) });
    expect(resolve_trace_id(req)).toBe('b'.repeat(32));
    expect(request_id_of(req)).toBeUndefined();
  });

  it('keeps a W3C-shaped x-request-id as request_id when a traceparent supplied the trace id', () => {
    const req = make_request({
      traceparent: `00-${'a'.repeat(32)}-00f067aa0ba902b7-01`,
      'x-request-id': 'b'.repeat(32),
    });
    expect(request_id_of(req)).toBe('b'.repeat(32));
  });

  it('keeps a safe x-request-id that is not a W3C trace id, apart from the trace id', () => {
    const req = make_request({ 'x-request-id': 'client-supplied-id-123' });
    expect(request_id_of(req)).toBe('client-supplied-id-123');
    expect(resolve_trace_id(req)).not.toBe('client-supplied-id-123');
  });

  it('accepts exactly 128 printable ASCII characters, and uses the first of repeated headers', () => {
    expect(
      request_id_of(make_request({ 'x-request-id': '~'.repeat(128) }))
    ).toBe('~'.repeat(128));
    expect(
      request_id_of(make_request({ 'x-request-id': ['first-id', 'second-id'] }))
    ).toBe('first-id');
  });

  it.each([
    ['absent', undefined],
    ['empty', ''],
    ['129 characters', 'a'.repeat(129)],
    ['a space', 'has space'],
    ['a control character', 'id\nforged-line'],
    ['non-ASCII', 'idé'],
  ])('drops an x-request-id that is %s', (_name, value) => {
    expect(
      request_id_of(make_request({ 'x-request-id': value }))
    ).toBeUndefined();
  });
});

describe('W3C traceparent parsing [ADR-MCP-0011]', () => {
  const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
  it.each([
    ['version ff', `ff-${TRACE}-00f067aa0ba902b7-01`],
    ['an all-zero parent-id', `00-${TRACE}-0000000000000000-01`],
    ['an all-zero trace-id', `00-${'0'.repeat(32)}-00f067aa0ba902b7-01`],
    ['version 00 with an extra field', `00-${TRACE}-00f067aa0ba902b7-01-extra`],
    ['upper-case hex', `00-${TRACE.toUpperCase()}-00f067aa0ba902b7-01`],
    ['a short parent-id', `00-${TRACE}-00f067aa-01`],
    ['bad flags', `00-${TRACE}-00f067aa0ba902b7-1`],
    ['too few fields', `00-${TRACE}`],
  ])('ignores a traceparent with %s', (_name, header) => {
    expect(resolve_trace_id(make_request({ traceparent: header }))).not.toBe(
      TRACE
    );
  });

  it('reads a later version by its first four fields, extra fields allowed', () => {
    expect(
      resolve_trace_id(
        make_request({
          traceparent: `01-${TRACE}-00f067aa0ba902b7-01-future-field`,
        })
      )
    ).toBe(TRACE);
  });
});

describe('request fields on log lines [MCP-NFR-SEC-0010]', () => {
  it('serializes only the method, the path without its query, and the allowlisted headers with bounded values', () => {
    expect(
      serialize_request({
        method: 'POST',
        url: '/mcp?token=planted-query-secret#frag',
        headers: {
          'user-agent': 'probe/1.0 (test)',
          'mcp-method': ['tools/call', 'ignored'],
          'mcp-name': 'x'.repeat(257),
          'mcp-protocol-version': '2026-07-28',
          'x-api-key': 'planted-api-key',
          authorization: 'Bearer planted-token',
          cookie: 'sid=planted-cookie',
        },
      })
    ).toEqual({
      method: 'POST',
      url: '/mcp',
      headers: {
        'user-agent': 'probe/1.0 (test)',
        'mcp-method': 'tools/call',
        'mcp-protocol-version': '2026-07-28',
      },
    });
  });

  it('serializes the response to its real status code, read from the raw response', () => {
    expect(
      serialize_response({ statusCode: null, raw: { statusCode: 404 } })
    ).toEqual({
      statusCode: 404,
    });
    expect(serialize_response({ statusCode: 201 })).toEqual({
      statusCode: 201,
    });
    expect(serialize_response({})).toEqual({ statusCode: null });
  });

  it('copes with a request missing method, url and headers', () => {
    expect(serialize_request({})).toEqual({ headers: {} });
    expect(serialize_request({ url: '/health', headers: null })).toEqual({
      url: '/health',
      headers: {},
    });
  });

  it('bounds a logged name to 128 printable ASCII characters without spaces', () => {
    expect(safe_log_name('widgets.get')).toBe('widgets.get');
    expect(safe_log_name('a'.repeat(129))).toBeUndefined();
    expect(safe_log_name('has space')).toBeUndefined();
    expect(safe_log_name(undefined)).toBeUndefined();
  });

  it('adds trace_id only at response finish: the recorded id, else a fresh resolution', () => {
    const req = make_request({});
    const open = { writableEnded: false } as ServerResponse;
    const finished = { writableEnded: true } as ServerResponse;
    expect(trace_id_on_completion(req, open)).toEqual({});
    expect(trace_id_on_completion(req, finished)['trace_id']).toMatch(
      /^[0-9a-f]{32}$/
    );
    record_trace_id(req, 'c'.repeat(32));
    expect(trace_id_on_completion(req, finished)).toEqual({
      trace_id: 'c'.repeat(32),
    });
  });

  it('wires the serializer and customProps into the pino-http options', () => {
    const options = buildPinoHttpOptions('production', false);
    expect(options.serializers?.['req']).toBe(serialize_request);
    expect(options.customProps).toBe(trace_id_on_completion);
  });
});

describe('pino-pretty key names [ADR-MCP-0011 Amendment A1]', () => {
  it('passes the ADR message and timestamp keys to pino-pretty in development', () => {
    const options = buildPinoHttpOptions('development', true);
    expect(options.transport).toMatchObject({
      target: 'pino-pretty',
      options: { messageKey: 'message', timestampKey: 'timestamp' },
    });
  });
});
