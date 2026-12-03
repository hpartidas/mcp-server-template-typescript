import { PinoLogger } from 'nestjs-pino';

import { ConfigService } from '@/config/config.service';
import { RequestStateProvider } from '@/mcp/request-state.provider';
import { ExampleDirectoryClient } from '@/upstream/example-directory/example-directory.client';
import {
  UpstreamHttpClient,
  type UpstreamTransport,
} from '@/upstream/upstream-http.client';

import { connect_mcp_client } from './support/mcp-client';
import {
  build_mcp_test_app,
  type McpTestHarness,
} from './support/mcp-test-app';
import { WIDGET_A_ID } from './support/fixtures';

const JSON_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};

/** A stub network transport bound to UPSTREAM_TRANSPORT, so the REAL
 * UpstreamHttpClient (real ConfigService + real PinoLogger injected by Nest
 * DI) and the real ExampleDirectoryClient run, and their call.start/call.end
 * lines land in the SAME captured stream the harness exposes. The
 * harness's default `{ lookup: jest.fn() }` override never produces those
 * lines at all. */
const stub_transport: UpstreamTransport = () =>
  Promise.resolve(
    new Response(JSON.stringify({ item: null }), { status: 200 })
  );

function lines_since(
  harness: McpTestHarness,
  since: number
): Record<string, unknown>[] {
  return harness.logLines().slice(since);
}

describe('call.start/call.end and failure logging, end to end [ADR-MCP-0011 Amendment A1]', () => {
  it('a tool call without traceparent or x-request-id that makes one upstream call yields mcp.request, call.start and call.end lines sharing ONE trace_id [MCP-NFR-OBS-0004]', async () => {
    const harness = await build_mcp_test_app((builder) =>
      builder
        .overrideProvider(ExampleDirectoryClient)
        .useClass(ExampleDirectoryClient)
        .overrideProvider(UpstreamHttpClient)
        .useFactory({
          factory: (config: ConfigService, pinoLogger: PinoLogger) =>
            new UpstreamHttpClient(config, pinoLogger, stub_transport),
          inject: [ConfigService, PinoLogger],
        })
    );

    try {
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'upstream:read',
      });
      // No traceparent, no x-request-id — connect_mcp_client sets no trace
      // header unless asked to.
      const { client } = await connect_mcp_client(harness.fastify, { token });
      const since = harness.logLines().length;

      const result = await client.callTool({
        name: 'upstream.lookup',
        arguments: { query: 'q' },
      });
      expect(result.isError).not.toBe(true);
      await client.close();

      const lines = lines_since(harness, since);
      const mcpRequest = lines.find((l) => l['event'] === 'mcp.request');
      const callStart = lines.find((l) => l['event'] === 'call.start');
      const callEnd = lines.find((l) => l['event'] === 'call.end');

      expect(mcpRequest).toBeDefined();
      expect(callStart).toBeDefined();
      expect(callEnd).toBeDefined();

      const traceId = mcpRequest?.['trace_id'];
      expect(typeof traceId).toBe('string');
      expect(callStart?.['trace_id']).toBe(traceId);
      expect(callEnd?.['trace_id']).toBe(traceId);
      expect(callEnd?.['call_id']).toBe(callStart?.['call_id']);

      // ADR-MCP-0011 Decision base field names, on the serialized lines:
      // `timestamp` (ISO 8601) and `message`, never pino's `time`/`msg`.
      for (const line of [mcpRequest, callStart, callEnd]) {
        expect(line).toMatchObject({
          level: expect.any(Number),
          service: expect.any(String),
          environment: 'test',
          release: expect.any(String),
        });
        expect(line?.['message']).toBe(line?.['event']);
        expect(line?.['timestamp']).toEqual(
          expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
        );
        expect(line).not.toHaveProperty('msg');
        expect(line).not.toHaveProperty('time');
      }
    } finally {
      await harness.close();
    }
  });

  it('a request without a trace header sends traceparent upstream carrying the same trace_id as its mcp.request and call lines [MCP-NFR-OBS-0004]', async () => {
    const seen: RequestInit[] = [];
    const recording: UpstreamTransport = (_url, init) => {
      seen.push(init);
      return stub_transport(_url, init);
    };
    const harness = await build_mcp_test_app((builder) =>
      builder
        .overrideProvider(ExampleDirectoryClient)
        .useClass(ExampleDirectoryClient)
        .overrideProvider(UpstreamHttpClient)
        .useFactory({
          factory: (config: ConfigService, pinoLogger: PinoLogger) =>
            new UpstreamHttpClient(config, pinoLogger, recording),
          inject: [ConfigService, PinoLogger],
        })
    );

    try {
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'upstream:read',
      });
      const { client } = await connect_mcp_client(harness.fastify, { token });
      const since = harness.logLines().length;

      await client.callTool({
        name: 'upstream.lookup',
        arguments: { query: 'q' },
      });
      await client.close();

      const lines = lines_since(harness, since);
      const traceId = lines.find((l) => l['event'] === 'mcp.request')?.[
        'trace_id'
      ];
      expect(traceId).toEqual(expect.stringMatching(/^[0-9a-f]{32}$/));
      const headers = seen[0]?.headers as Record<string, string>;
      expect(headers['traceparent']).toMatch(
        new RegExp(`^00-${String(traceId)}-[0-9a-f]{16}-01$`)
      );
    } finally {
      await harness.close();
    }
  });

  it('no captured line, request completed included, carries a planted x-api-key, authorization, cookie or unknown header; request completed carries the trace_id [MCP-NFR-SEC-0010]', async () => {
    const harness = await build_mcp_test_app((builder) =>
      builder
        .overrideProvider(ExampleDirectoryClient)
        .useClass(ExampleDirectoryClient)
        .overrideProvider(UpstreamHttpClient)
        .useFactory({
          factory: (config: ConfigService, pinoLogger: PinoLogger) =>
            new UpstreamHttpClient(config, pinoLogger, stub_transport),
          inject: [ConfigService, PinoLogger],
        })
    );

    try {
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'upstream:read',
      });
      const planted = {
        'x-api-key': 'planted-x-api-key-7731',
        cookie: 'sid=planted-cookie-7732',
        'x-planted-unknown': 'planted-unknown-7733',
      };
      const { client } = await connect_mcp_client(harness.fastify, {
        token,
        headers: planted,
      });
      const since = harness.logLines().length;

      await client.callTool({
        name: 'upstream.lookup',
        arguments: { query: 'q' },
      });
      await client.close();

      const lines = lines_since(harness, since);
      // Non-vacuity: the lines that used to carry every header are here.
      const events = lines.map((l) => l['event'] ?? l['message']);
      expect(events).toEqual(
        expect.arrayContaining([
          'call.start',
          'call.end',
          'mcp.request',
          'request completed',
        ])
      );
      const text = JSON.stringify(lines);
      for (const value of [...Object.values(planted), token]) {
        expect(text).not.toContain(value);
      }
      for (const line of lines) {
        const req = line['req'] as
          { headers?: Record<string, string> } | undefined;
        if (req?.headers !== undefined) {
          expect(Object.keys(req.headers)).toEqual(
            expect.not.arrayContaining([
              'x-api-key',
              'cookie',
              'authorization',
              'host',
            ])
          );
        }
      }

      const mcpRequest = lines.find((l) => l['event'] === 'mcp.request');
      const completed = lines.find((l) => l['message'] === 'request completed');
      expect(completed?.['trace_id']).toEqual(
        expect.stringMatching(/^[0-9a-f]{32}$/)
      );
      expect(completed?.['trace_id']).toBe(mcpRequest?.['trace_id']);
    } finally {
      await harness.close();
    }
  });

  const LEGACY_INIT = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'probe', version: '1' },
    },
  };
  const MODERN = '2026-07-28';

  // Each classified SDK rejection, triggered through the real SDK, so a
  // change to any matched class or message prefix in node_modules fails
  // here (ADR-MCP-0011 A1, "SDK rejections are client errors").
  it.each([
    [
      'modern: a body that is not a JSON-RPC message',
      {},
      JSON.stringify({}),
      400,
      'invalid-json-rpc-body',
    ],
    [
      'modern: text/plain content type',
      { 'content-type': 'text/plain' },
      '{}',
      415,
      'unsupported_media_type',
    ],
    [
      'modern: an invalid _meta envelope',
      { 'mcp-method': 'tools/list', 'mcp-protocol-version': MODERN },
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: { _meta: { 'io.modelcontextprotocol/protocolVersion': 'x' } },
      }),
      400,
      'envelope-invalid',
    ],
    [
      'modern: a protocol version header with no body claim',
      { 'mcp-method': 'tools/call', 'mcp-protocol-version': MODERN },
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      }),
      400,
      'modern-header-without-claim',
    ],
    [
      'modern: an unsupported protocol version (UnsupportedProtocolVersionError)',
      { 'mcp-method': 'tools/list', 'mcp-protocol-version': '2099-01-01' },
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2099-01-01',
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
      400,
      'unsupported_protocol_version',
    ],
    [
      'legacy: accept without text/event-stream',
      { accept: 'application/json' },
      JSON.stringify(LEGACY_INIT),
      406,
      'not_acceptable',
    ],
    [
      'legacy: an unsupported protocol version header',
      { 'mcp-protocol-version': '1999-01-01' },
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      }),
      400,
      'bad_request',
    ],
    [
      'legacy: a batch over 100 messages',
      {},
      JSON.stringify(
        Array.from({ length: 101 }, (_, i) => ({
          jsonrpc: '2.0',
          id: i,
          method: 'tools/list',
          params: {},
        }))
      ),
      400,
      'invalid_request',
    ],
    [
      'legacy: two initialize requests in one batch',
      {},
      JSON.stringify([LEGACY_INIT, { ...LEGACY_INIT, id: 2 }]),
      400,
      'invalid_request',
    ],
  ] as const)(
    'SDK rejection, %s: one mcp.client_rejection at warn, no failure, nothing at error [MCP-NFR-OBS-0002]',
    async (_name, headers, payload, status, reason) => {
      const harness = await build_mcp_test_app();

      try {
        const token = await harness.mintToken({
          sub: 'user-a',
          scope: 'widgets:read',
        });
        const since = harness.logLines().length;

        const response = await harness.fastify.inject({
          method: 'POST',
          url: '/mcp',
          headers: {
            ...JSON_HEADERS,
            authorization: `Bearer ${token}`,
            ...headers,
          },
          payload,
        });
        expect(response.statusCode).toBe(status);

        const lines = lines_since(harness, since);
        expect(lines.filter((l) => l['event'] === 'failure')).toEqual([]);
        expect(lines.some((l) => Number(l['level']) >= 50)).toBe(false);
        const rejections = lines.filter(
          (l) => l['event'] === 'mcp.client_rejection'
        );
        expect(rejections).toHaveLength(1);
        expect(rejections[0]).toMatchObject({ level: 40, reason });
        expect(rejections[0]?.['trace_id']).toEqual(
          expect.stringMatching(/^[0-9a-f]{32}$/)
        );

        const completed = lines.find(
          (l) => l['message'] === 'request completed'
        );
        expect(completed?.['res']).toEqual({ statusCode: status });
      } finally {
        await harness.close();
      }
    }
  );

  it('a safe non-W3C x-request-id is kept as request_id on the mcp.request and call lines, and never becomes the trace id [MCP-NFR-OBS-0005]', async () => {
    const harness = await build_mcp_test_app((builder) =>
      builder
        .overrideProvider(ExampleDirectoryClient)
        .useClass(ExampleDirectoryClient)
        .overrideProvider(UpstreamHttpClient)
        .useFactory({
          factory: (config: ConfigService, pinoLogger: PinoLogger) =>
            new UpstreamHttpClient(config, pinoLogger, stub_transport),
          inject: [ConfigService, PinoLogger],
        })
    );

    try {
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'upstream:read',
      });
      const { client } = await connect_mcp_client(harness.fastify, {
        token,
        headers: { 'x-request-id': 'caller-order-42' },
      });
      const since = harness.logLines().length;

      await client.callTool({
        name: 'upstream.lookup',
        arguments: { query: 'q' },
      });
      await client.close();

      const lines = lines_since(harness, since).filter((l) =>
        ['mcp.request', 'call.start', 'call.end'].includes(String(l['event']))
      );
      expect(lines.map((l) => l['event'])).toEqual(
        expect.arrayContaining(['mcp.request', 'call.start', 'call.end'])
      );
      for (const line of lines) {
        expect(line['request_id']).toBe('caller-order-42');
        expect(line['trace_id']).toEqual(
          expect.stringMatching(/^[0-9a-f]{32}$/)
        );
      }
    } finally {
      await harness.close();
    }
  });

  it('an upstream call that hangs past its timeout logs call.start and a call.end with outcome timeout, same call_id [MCP-NFR-OBS-0003]', async () => {
    const hanging: UpstreamTransport = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new Error('aborted'))
        );
      });
    const harness = await build_mcp_test_app((builder) =>
      builder
        .overrideProvider(ExampleDirectoryClient)
        .useFactory({
          // The real client, with the configured timeout cut to 50 ms so
          // the hang ends quickly.
          factory: (config: ConfigService, http: UpstreamHttpClient) =>
            new ExampleDirectoryClient(
              {
                config: { ...config.config, upstreamTimeoutMs: 50 },
              } as unknown as ConfigService,
              http
            ),
          inject: [ConfigService, UpstreamHttpClient],
        })
        .overrideProvider(UpstreamHttpClient)
        .useFactory({
          factory: (config: ConfigService, pinoLogger: PinoLogger) =>
            new UpstreamHttpClient(config, pinoLogger, hanging),
          inject: [ConfigService, PinoLogger],
        })
    );

    try {
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'upstream:read',
      });
      const { client } = await connect_mcp_client(harness.fastify, { token });
      const since = harness.logLines().length;

      const result = await client.callTool({
        name: 'upstream.lookup',
        arguments: { query: 'q' },
      });
      expect(result.isError).toBe(true);
      await client.close();

      const lines = lines_since(harness, since);
      const start = lines.find((l) => l['event'] === 'call.start');
      const end = lines.find((l) => l['event'] === 'call.end');
      expect(start).toMatchObject({
        target: 'example-directory',
        operation: 'GET /lookup',
        level: 30,
      });
      expect(end).toMatchObject({ outcome: 'timeout', level: 50 });
      expect(end?.['call_id']).toBe(start?.['call_id']);
      expect(typeof end?.['duration_ms']).toBe('number');
      // call.start must be written when the call begins, not after the
      // timeout fires: its timestamp precedes call.end's by about the 50 ms
      // timeout. A call.start logged in the finally block, next to call.end,
      // fails this.
      const startedAt = Date.parse(String(start?.['timestamp']));
      const endedAt = Date.parse(String(end?.['timestamp']));
      expect(endedAt - startedAt).toBeGreaterThanOrEqual(40);
    } finally {
      await harness.close();
    }
  });

  it('a failure line carries the caller request_id [MCP-NFR-OBS-0005]', async () => {
    const harness = await build_mcp_test_app();

    try {
      harness.repository.seed(WIDGET_A_ID, 'gizmo', 'user-a');
      jest
        .spyOn(harness.repository, 'find_by_id_for_owner')
        .mockRejectedValueOnce(new Error('connection reset unexpectedly'));
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:read',
      });
      const { client } = await connect_mcp_client(harness.fastify, {
        token,
        headers: { 'x-request-id': 'caller-order-43' },
      });
      const since = harness.logLines().length;

      await client.callTool({
        name: 'widgets.get',
        arguments: { id: WIDGET_A_ID },
      });
      await client.close();

      const failure = lines_since(harness, since).find(
        (l) => l['event'] === 'failure'
      );
      expect(failure?.['request_id']).toBe('caller-order-43');
    } finally {
      await harness.close();
    }
  });

  it('a service throwing an unexpected error during a tool call logs exactly one failure line at error, and the tool result stays a safe isError [MCP-NFR-OBS-0004]', async () => {
    const harness = await build_mcp_test_app();

    try {
      harness.repository.seed(WIDGET_A_ID, 'gizmo', 'user-a');
      jest
        .spyOn(harness.repository, 'find_by_id_for_owner')
        .mockRejectedValueOnce(new Error('connection reset unexpectedly'));

      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:read',
      });
      const { client } = await connect_mcp_client(harness.fastify, { token });
      const since = harness.logLines().length;

      const result = await client.callTool({
        name: 'widgets.get',
        arguments: { id: WIDGET_A_ID },
      });
      expect(result.isError).toBe(true);
      await client.close();

      const lines = lines_since(harness, since);
      const failures = lines.filter((l) => l['event'] === 'failure');
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        level: 50, // pino error
        error_class: 'Error',
        message: 'widgets.get failed unexpectedly',
      });
      const serialized = JSON.stringify(failures[0]);
      expect(serialized).not.toContain('connection reset unexpectedly');

      // Correlates with the same request's mcp.request line.
      const mcpRequest = lines.find((l) => l['event'] === 'mcp.request');
      expect(failures[0]?.['trace_id']).toBe(mcpRequest?.['trace_id']);
    } finally {
      await harness.close();
    }
  });

  it('an unexpected error escaping a tool handler entirely (outside its own try/catch) is caught by the central tool wrapper: generic isError text, one failure line, the planted marker never reaches the tool result or any log field [MCP-NFR-OBS-0004]', async () => {
    const harness = await build_mcp_test_app();

    try {
      harness.repository.seed(WIDGET_A_ID, 'gizmo', 'user-a');
      // widgets.delete's requestState.codec.mint() call runs OUTSIDE the
      // tool's own try/catch (see widgets-delete.tool.ts) — the real
      // escape hatch install_tool_error_wrapper exists to catch, not
      // something any tool already handles itself.
      const provider = harness.app.get(RequestStateProvider);
      const marker = 'planted-marker-db-connection-string-secret';
      jest
        .spyOn(provider.codec, 'mint')
        .mockRejectedValueOnce(new Error(marker));

      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:write',
      });
      const { client } = await connect_mcp_client(harness.fastify, { token });
      const since = harness.logLines().length;

      const result = await client.callTool({
        name: 'widgets.delete',
        arguments: { id: WIDGET_A_ID },
      });
      expect(result.isError).toBe(true);
      const block = result.content[0];
      const text = block?.type === 'text' ? block.text : '';
      expect(text).toBe('The tool failed unexpectedly. Try again later.');
      await client.close();

      const lines = lines_since(harness, since);
      const failures = lines.filter((l) => l['event'] === 'failure');
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        error_class: 'Error',
        message: 'widgets.delete failed unexpectedly',
      });
      // The marker never reaches the tool result, and never reaches any
      // captured log line either (log_failure never logs the raw message).
      expect(JSON.stringify(result)).not.toContain(marker);
      expect(JSON.stringify(lines)).not.toContain(marker);
    } finally {
      await harness.close();
    }
  });

  it("an input validation failure still returns a tool isError result carrying the SDK's own validation message, never a JSON-RPC error [MCP-FR-0003]", async () => {
    const harness = await build_mcp_test_app();

    try {
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:read',
      });
      const { client } = await connect_mcp_client(harness.fastify, { token });

      // WidgetIdInputSchema requires id: z.uuid() — this fails validation
      // BEFORE the tool handler (and this template's wrapper) ever runs.
      const result = await client.callTool({
        name: 'widgets.get',
        arguments: { id: 'not-a-uuid' },
      });

      expect(result.isError).toBe(true);
      const block = result.content[0];
      const text = block?.type === 'text' ? block.text : '';
      expect(text).toMatch(/input validation error/i);
      await client.close();
    } finally {
      await harness.close();
    }
  });

  it('output that fails its own output schema never reaches the SDK-owned validateToolOutput check: exactly one failure line, a generic isError result, and the bad field never leaks [MCP-NFR-OBS-0004]', async () => {
    const harness = await build_mcp_test_app();

    try {
      const marker = 'planted-marker-not-a-real-datetime';
      // WidgetSchema requires createdAt: z.iso.datetime() — this row passes
      // the repository/service layer (no thrown error) but fails the
      // TOOL's own outputSchema, the exact class install_tool_error_wrapper
      // now validates before returning to the SDK.
      jest
        .spyOn(harness.repository, 'find_by_id_for_owner')
        .mockResolvedValueOnce({
          id: WIDGET_A_ID,
          name: 'gizmo',
          createdAt: marker,
        });

      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:read',
      });
      const { client } = await connect_mcp_client(harness.fastify, { token });
      const since = harness.logLines().length;

      const result = await client.callTool({
        name: 'widgets.get',
        arguments: { id: WIDGET_A_ID },
      });
      expect(result.isError).toBe(true);
      const block = result.content[0];
      const text = block?.type === 'text' ? block.text : '';
      // Never the SDK's own raw "Output validation error: ..." message,
      // which would have echoed the marker for some Zod issue codes.
      expect(text).toBe('The tool failed unexpectedly. Try again later.');
      await client.close();

      const lines = lines_since(harness, since);
      const failures = lines.filter((l) => l['event'] === 'failure');
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        error_class: 'ToolOutputSchemaError',
        message:
          'widgets.get produced output that failed its own output schema',
      });
      expect(JSON.stringify(result)).not.toContain(marker);
      expect(JSON.stringify(lines)).not.toContain(marker);
    } finally {
      await harness.close();
    }
  });
});
