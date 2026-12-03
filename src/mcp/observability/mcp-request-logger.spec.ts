import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PinoLogger } from 'nestjs-pino';

import type { AuthInfoWithActor } from '../auth/jwks-token.verifier';

import { McpRequestLogger } from './mcp-request-logger';

type FakeRes = ServerResponse &
  EventEmitter & { write: jest.Mock; end: jest.Mock };

function make_res(statusCode: number): FakeRes {
  const res = new EventEmitter() as unknown as FakeRes;
  res.statusCode = statusCode;
  res.write = jest.fn(() => true);
  res.end = jest.fn(() => res);
  return res;
}

function make_request(
  opts: {
    headers?: Record<string, string | string[]>;
    method?: string;
    auth?: Partial<AuthInfoWithActor>;
  } = {}
): FastifyRequest {
  const headers = opts.headers ?? {};
  const raw = { headers, auth: opts.auth } as unknown as IncomingMessage;
  return {
    method: opts.method ?? 'POST',
    headers,
    raw,
  } as unknown as FastifyRequest;
}

function make_logger(): PinoLogger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as PinoLogger;
}

// ADR-MCP-0011 Amendment A1: the trace id is now resolved ONCE by the
// caller (mcp.module.ts's onRequest hook) and passed in — attach() no
// longer resolves it itself.
const TRACE_ID = 'a'.repeat(32);

describe('McpRequestLogger (ADR-MCP-0011 MCP-NFR-OBS-0001)', () => {
  it.each([
    ['a space', 'widgets get'],
    ['129 characters', 'w'.repeat(129)],
    ['a newline', 'widgets\nget'],
  ])(
    'omits an Mcp-Name with %s, and logs an unsafe Mcp-Method as invalid',
    (_name, value) => {
      const logger = make_logger();
      const requestLogger = new McpRequestLogger(logger);
      const request = make_request({
        headers: { 'mcp-method': `${value} `, 'mcp-name': value },
      });
      const res = make_res(200);
      requestLogger.attach(
        request,
        { raw: res } as unknown as FastifyReply,
        TRACE_ID
      );
      res.emit('finish');

      const [fields] = (logger.info as jest.Mock).mock.calls[0] as [
        Record<string, unknown>,
      ];
      expect(fields).not.toHaveProperty('mcp_name');
      expect(fields['mcp_method']).toBe('invalid');
    }
  );

  it('logs at info with ok when the response is a successful JSON-RPC result', () => {
    const logger = make_logger();
    const requestLogger = new McpRequestLogger(logger);
    const request = make_request({
      headers: { 'mcp-method': 'tools/call', 'mcp-name': 'widgets.get' },
      auth: { clientId: 'user-a', actorType: 'user' },
    });
    const res = make_res(200);
    const reply = { raw: res } as unknown as FastifyReply;

    requestLogger.attach(request, reply, TRACE_ID);
    res.write(
      Buffer.from(
        JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [] } })
      )
    );
    res.emit('finish');

    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    const [fields, event] = (logger.info as jest.Mock).mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    expect(event).toBe('mcp.request');
    expect(fields).toMatchObject({
      mcp_method: 'tools/call',
      mcp_name: 'widgets.get',
      outcome: 'ok',
      http_status: 200,
      actor_id: 'user-a',
      auth_id: 'user-a',
      actor_type: 'user',
    });
    expect(fields['trace_id']).toBe(TRACE_ID);
    expect(typeof fields['duration_ms']).toBe('number');
    expect(fields).not.toHaveProperty('jsonrpc_code');
  });

  it('uses the trace id passed to attach() — never resolves its own [ADR-MCP-0011 A1]', () => {
    const logger = make_logger();
    const requestLogger = new McpRequestLogger(logger);
    const request = make_request({
      headers: {
        'mcp-method': 'tools/list',
        // A traceparent header present on the request must NOT influence
        // the logged trace_id — attach() no longer reads headers at all,
        // only the traceId parameter it was given.
        traceparent: `00-${'f'.repeat(32)}-${'0'.repeat(16)}-01`,
      },
    });
    const res = make_res(200);
    const reply = { raw: res } as unknown as FastifyReply;

    requestLogger.attach(request, reply, TRACE_ID);
    res.end(Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })));
    res.emit('finish');

    const [fields] = (logger.info as jest.Mock).mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(fields['trace_id']).toBe(TRACE_ID);
  });

  it('omits mcp_name when the Mcp-Name header is absent', () => {
    const logger = make_logger();
    const requestLogger = new McpRequestLogger(logger);
    const request = make_request({ headers: { 'mcp-method': 'tools/list' } });
    const res = make_res(200);
    const reply = { raw: res } as unknown as FastifyReply;

    requestLogger.attach(request, reply, TRACE_ID);
    res.write(
      Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }))
    );
    res.emit('finish');

    const [fields] = (logger.info as jest.Mock).mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(fields).not.toHaveProperty('mcp_name');
  });

  it("falls back to the HTTP method when Mcp-Method is absent on a non-POST request (the SDK's own 405 path)", () => {
    const logger = make_logger();
    const requestLogger = new McpRequestLogger(logger);
    const request = make_request({ method: 'GET', headers: {} });
    const res = make_res(405);
    const reply = { raw: res } as unknown as FastifyReply;

    requestLogger.attach(request, reply, TRACE_ID);
    res.write(
      Buffer.from(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32000, message: 'Method not allowed.' },
        })
      )
    );
    res.emit('finish');

    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [fields] = (logger.warn as jest.Mock).mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(fields).toMatchObject({
      mcp_method: 'GET',
      outcome: 'jsonrpc_error',
      jsonrpc_code: -32000,
      http_status: 405,
    });
  });

  it("falls back to 'unknown' for Mcp-Method when absent on a POST request", () => {
    const logger = make_logger();
    const requestLogger = new McpRequestLogger(logger);
    const request = make_request({ method: 'POST', headers: {} });
    const res = make_res(401);
    const reply = { raw: res } as unknown as FastifyReply;

    requestLogger.attach(request, reply, TRACE_ID);
    res.end(
      Buffer.from(
        JSON.stringify({ error: 'invalid_token', error_description: 'x' })
      )
    );
    res.emit('finish');

    const [fields] = (logger.warn as jest.Mock).mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(fields['mcp_method']).toBe('unknown');
    expect(fields).not.toHaveProperty('actor_id');
    expect(fields).not.toHaveProperty('auth_id');
    expect(fields).not.toHaveProperty('actor_type');
  });

  it('omits actor_id/auth_id when auth.clientId is the empty string (no identity claim on the token)', () => {
    const logger = make_logger();
    const requestLogger = new McpRequestLogger(logger);
    const request = make_request({
      headers: { 'mcp-method': 'tools/list' },
      auth: { clientId: '', actorType: 'machine' },
    });
    const res = make_res(200);
    const reply = { raw: res } as unknown as FastifyReply;

    requestLogger.attach(request, reply, TRACE_ID);
    res.end(Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })));
    res.emit('finish');

    const [fields] = (logger.info as jest.Mock).mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(fields).not.toHaveProperty('actor_id');
    expect(fields).not.toHaveProperty('auth_id');
    // actor_type is independent of clientId — still reported.
    expect(fields['actor_type']).toBe('machine');
  });

  it('logs at error for a genuine fault (5xx)', () => {
    const logger = make_logger();
    const requestLogger = new McpRequestLogger(logger);
    const request = make_request({ headers: { 'mcp-method': 'tools/call' } });
    const res = make_res(500);
    const reply = { raw: res } as unknown as FastifyReply;

    requestLogger.attach(request, reply, TRACE_ID);
    res.end(Buffer.from('not json'));
    res.emit('finish');

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
    const [fields] = (logger.error as jest.Mock).mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(fields).toMatchObject({
      outcome: 'jsonrpc_error',
      http_status: 500,
    });
  });

  it('accepts string chunks (not only Buffer/Uint8Array) written to the raw response', () => {
    const logger = make_logger();
    const requestLogger = new McpRequestLogger(logger);
    const request = make_request({ headers: { 'mcp-method': 'tools/list' } });
    const res = make_res(200);
    const reply = { raw: res } as unknown as FastifyReply;

    requestLogger.attach(request, reply, TRACE_ID);
    res.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }));
    res.emit('finish');

    const [fields] = (logger.info as jest.Mock).mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(fields['outcome']).toBe('ok');
  });

  it('ignores a chunk of an unsupported type (neither string nor Uint8Array) without throwing', () => {
    const logger = make_logger();
    const requestLogger = new McpRequestLogger(logger);
    const request = make_request({ headers: { 'mcp-method': 'tools/list' } });
    const res = make_res(200);
    const reply = { raw: res } as unknown as FastifyReply;

    requestLogger.attach(request, reply, TRACE_ID);
    // A real ServerResponse#end can be called with just a callback and no
    // chunk at all — collect_chunk must no-op rather than throw.
    res.end(() => undefined);
    res.emit('finish');

    expect(logger.info).toHaveBeenCalledTimes(1);
    const [fields] = (logger.info as jest.Mock).mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(fields['outcome']).toBe('jsonrpc_error'); // empty body, no result
  });

  it('takes the first Mcp-Method/Mcp-Name value when either header arrives as an array', () => {
    const logger = make_logger();
    const requestLogger = new McpRequestLogger(logger);
    const request = make_request({
      headers: {
        'mcp-method': ['tools/call', 'other'],
        'mcp-name': ['widgets.get', 'other'],
      },
    });
    const res = make_res(200);
    const reply = { raw: res } as unknown as FastifyReply;

    requestLogger.attach(request, reply, TRACE_ID);
    res.end(Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })));
    res.emit('finish');

    const [fields] = (logger.info as jest.Mock).mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(fields).toMatchObject({
      mcp_method: 'tools/call',
      mcp_name: 'widgets.get',
    });
  });
});
