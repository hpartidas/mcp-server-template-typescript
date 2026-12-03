import type { InputRequiredResult } from '@modelcontextprotocol/client';
import { isInputRequiredResult } from '@modelcontextprotocol/client';
import http from 'node:http';

import type * as sdk from '@modelcontextprotocol/server';
import { UnsupportedProtocolVersionError } from '@modelcontextprotocol/server';
import type { McpServer } from '@modelcontextprotocol/server';
import { PinoLogger } from 'nestjs-pino';
import { z } from 'zod';

import { McpServerFactory } from '@/mcp/mcp-server.factory';
import type { ScopedRegistrar } from '@/mcp/scope-registration';
import type * as tool_scopes from '@/mcp/tools/tool-scopes';
import { RequestStateProvider } from '@/mcp/request-state.provider';
import { WidgetsService } from '@/modules/widgets/widgets.service';
import { ExampleDirectoryClient } from '@/upstream/example-directory/example-directory.client';

import { WIDGET_A_ID } from './support/fixtures';
import { connect_mcp_client } from './support/mcp-client';
import {
  build_mcp_test_app,
  type McpTestHarness,
} from './support/mcp-test-app';

// The probe primitives are listed in the scope maps, so the dispatch check
// admits them and the startup check finds every entry registered.
jest.mock('@/mcp/tools/tool-scopes', () => {
  const actual = jest.requireActual<typeof tool_scopes>(
    '@/mcp/tools/tool-scopes'
  );
  return {
    ...actual,
    TOOL_SCOPES: {
      ...actual.TOOL_SCOPES,
      'probe.tool': ['widgets:read'],
      'probe.scope': ['probe_scope:read'],
      'probe.report': ['widgets:read'],
      'probe.slow': ['widgets:read'],
    },
    RESOURCE_SCOPES: {
      ...actual.RESOURCE_SCOPES,
      'probe-resource': { uri: 'probe://resource', scopes: ['widgets:read'] },
      'probe-template': {
        uri_template: 'probe://item/{id}',
        scopes: ['widgets:read'],
      },
    },
    PROMPT_SCOPES: { ...actual.PROMPT_SCOPES, 'probe.prompt': [] },
    DECLARED_SCOPES: [...actual.DECLARED_SCOPES, 'probe_scope:read'],
  };
});

/** What the probe.scope challenge throws. The registrar builds every scope
 * challenge with requireScopes, so the probe's challenge is the SDK's one
 * for its marker scope, made to throw. */
const mockScopeFault = { message: '' };
jest.mock('@modelcontextprotocol/server', () => {
  const actual = jest.requireActual<typeof sdk>('@modelcontextprotocol/server');
  return {
    ...actual,
    requireScopes: (
      ...scopes: Parameters<typeof actual.requireScopes>
    ): ReturnType<typeof actual.requireScopes> =>
      scopes[0] === 'probe_scope:read'
        ? () => {
            throw new Error(mockScopeFault.message);
          }
        : actual.requireScopes(...scopes),
  };
});

/**
 * ADR-MCP-0011 Amendment A1, MCP-NFR-OBS-0002 and MCP-NFR-OBS-0004: whether
 * an SDK error is a client rejection or a server fault is decided by where
 * it came from and what the SDK answered, never by its class or text. Each
 * case here is a reviewer's probe (review round 8), on the real app and the
 * real SDK, on both legs where the probe applies.
 */

const JSON_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};
const MODERN = '2026-07-28';
const LEGACY = '2025-06-18';
const ENVELOPE = {
  'io.modelcontextprotocol/protocolVersion': MODERN,
  'io.modelcontextprotocol/clientCapabilities': {},
};

type Leg = 'modern' | 'legacy';

/** A `tools/call` for `name` on the given leg. */
function tool_call(
  leg: Leg,
  name: string
): {
  headers: Record<string, string>;
  payload: string;
} {
  const params: Record<string, unknown> = { name, arguments: {} };
  if (leg === 'modern') params['_meta'] = ENVELOPE;
  return {
    headers:
      leg === 'modern'
        ? {
            'mcp-method': 'tools/call',
            'mcp-name': name,
            'mcp-protocol-version': MODERN,
          }
        : { 'mcp-protocol-version': LEGACY },
    payload: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params,
    }),
  };
}

async function post(
  harness: McpTestHarness,
  headers: Record<string, string>,
  payload: string
): Promise<{ status: number; lines: Record<string, unknown>[] }> {
  const token = await harness.mintToken({
    sub: 'user-a',
    scope: 'widgets:read widgets:write upstream:read probe_scope:read',
  });
  const since = harness.logLines().length;
  const response = await harness.fastify.inject({
    method: 'POST',
    url: '/mcp',
    headers: { ...JSON_HEADERS, authorization: `Bearer ${token}`, ...headers },
    payload,
  });
  return {
    status: response.statusCode,
    lines: harness.logLines().slice(since),
  };
}

function events(
  lines: Record<string, unknown>[],
  event: string
): Record<string, unknown>[] {
  return lines.filter((l) => l['event'] === event);
}

/** The probe primitives' callbacks. Each test sets the ones it needs;
 * `reset_probes` restores the harmless defaults before every test. */
type ProbeCallback = (...args: never[]) => unknown;
const ok_tool = (): Promise<{ content: [] }> =>
  Promise.resolve({ content: [] });
const probes: Record<
  'tool' | 'report' | 'slow' | 'resource' | 'template_list' | 'prompt',
  ProbeCallback
> = {
  tool: ok_tool,
  report: ok_tool,
  slow: ok_tool,
  resource: () => Promise.resolve({ contents: [] }),
  template_list: () => Promise.resolve({ resources: [] }),
  prompt: () => ({ messages: [] }),
};
const DEFAULT_PROBES = { ...probes };
beforeEach(() => {
  Object.assign(probes, DEFAULT_PROBES);
  mockScopeFault.message = 'unset probe.scope fault';
});

/**
 * Builds the app with the real server factory. The probes are registered
 * through the real ScopedRegistrar, after the real primitives and before
 * the seal, so the app-callback guard wraps them exactly as it wraps the
 * app's own (ADR-MCP-0010 MCP-FR-0008, ADR-MCP-0011 A1). The scope maps
 * list them (jest.mock above), so the dispatch check lets them through.
 * `change` runs on each built server (for handlers outside the registrar,
 * such as notification handlers); `instead` replaces a request's server
 * build, never the one McpModule builds at startup.
 */
async function app_with_factory(
  change: (server: McpServer) => void = () => undefined,
  instead?: () => never
): Promise<McpTestHarness> {
  return build_mcp_test_app((builder) =>
    builder.overrideProvider(McpServerFactory).useFactory({
      factory: (
        widgets: WidgetsService,
        directory: ExampleDirectoryClient,
        state: RequestStateProvider,
        logger: PinoLogger
      ) => {
        const real = new McpServerFactory(widgets, directory, state, logger);
        // register_primitives is a plain method now (not an arrow field), so
        // extracting it loses its `this` binding — bind it explicitly before
        // detaching it from the instance.
        const base = real.register_primitives.bind(real);
        let current!: McpServer;
        real.register_primitives = (registrar: ScopedRegistrar): void => {
          base(registrar);
          register_probes(registrar, () => current);
        };
        let builds = 0;
        return {
          create: (ctx: never): McpServer => {
            // The first build is McpModule's startup check.
            if (instead !== undefined && builds++ > 0) instead();
            current = real.create(ctx);
            change(current);
            return current;
          },
        };
      },
      inject: [
        WidgetsService,
        ExampleDirectoryClient,
        RequestStateProvider,
        PinoLogger,
      ],
    })
  );
}

function register_probes(
  registrar: ScopedRegistrar,
  server: () => McpServer
): void {
  const tool = (name: string, cb: () => unknown): void => {
    registrar.register_tool(
      name as never,
      { description: 'probe', inputSchema: z.object({}) },
      cb as never
    );
  };
  tool('probe.tool', () => probes.tool());
  tool('probe.scope', ok_tool);
  tool('probe.report', () =>
    (probes.report as (s: McpServer) => unknown)(server())
  );
  tool('probe.slow', () =>
    (probes.slow as (s: McpServer) => unknown)(server())
  );
  registrar.register_resource('probe-resource' as never, {}, (() =>
    probes.resource()) as never);
  registrar.register_resource_template(
    'probe-template' as never,
    { list: (() => probes.template_list()) as never },
    {},
    () => Promise.resolve({ contents: [] })
  );
  registrar.register_prompt(
    'probe.prompt' as never,
    { description: 'probe' },
    (() => probes.prompt()) as never
  );
}

describe('SDK errors are classified by origin, not by text [MCP-NFR-OBS-0002, MCP-NFR-OBS-0004]', () => {
  describe.each<Leg>(['modern', 'legacy'])('%s leg', (leg) => {
    it.each([
      [
        'an Error with a client-rejection prefix',
        () => new Error('Invalid Request: planted server fault in factory'),
      ],
      [
        'an UnsupportedProtocolVersionError',
        () =>
          new UnsupportedProtocolVersionError({
            supported: [MODERN],
            requested: '2099-01-01',
          }),
      ],
    ])(
      'a server factory throwing %s logs one failure at error, never a client rejection',
      async (_name, make) => {
        const harness = await app_with_factory(
          () => undefined,
          () => {
            throw make();
          }
        );
        try {
          const { headers, payload } = tool_call(leg, 'widgets.get');
          const { status, lines } = await post(harness, headers, payload);
          expect(status).toBeGreaterThanOrEqual(500);
          expect(events(lines, 'mcp.client_rejection')).toEqual([]);
          expect(events(lines, 'failure')).toHaveLength(1);
          expect(events(lines, 'failure')[0]).toMatchObject({ level: 50 });
        } finally {
          await harness.close();
        }
      }
    );

    it('a scope challenge resolver throwing a client-rejection prefix logs one failure at error', async () => {
      mockScopeFault.message =
        'Bad Request: planted server fault in scope resolver';
      const harness = await app_with_factory();
      try {
        const { headers, payload } = tool_call(leg, 'probe.scope');
        const { status, lines } = await post(harness, headers, payload);
        expect(status).toBeGreaterThanOrEqual(500);
        expect(events(lines, 'mcp.client_rejection')).toEqual([]);
        expect(events(lines, 'failure')).toHaveLength(1);
      } finally {
        await harness.close();
      }
    });
  });

  it('a fault inside the requestState verify hook logs one failure at error, never a requestState rejection', async () => {
    const harness = await app_with_factory();
    try {
      harness.repository.seed(WIDGET_A_ID, 'gizmo', 'user-a');
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:write',
      });
      const { client } = await connect_mcp_client(harness.fastify, { token });
      const first = (await client.request(
        {
          method: 'tools/call',
          params: { name: 'widgets.delete', arguments: { id: WIDGET_A_ID } },
        },
        { allowInputRequired: true }
      )) as unknown as InputRequiredResult;
      expect(isInputRequiredResult(first)).toBe(true);

      const provider = harness.app.get(RequestStateProvider);
      jest
        .spyOn(provider.codec, 'verify')
        .mockRejectedValueOnce(new TypeError('revocation store unreachable'));
      const since = harness.logLines().length;

      await expect(
        client.request(
          {
            method: 'tools/call',
            params: {
              name: 'widgets.delete',
              arguments: { id: WIDGET_A_ID },
              inputResponses: {
                confirm: { action: 'accept', content: { confirm: true } },
              },
              requestState: first.requestState,
            },
          },
          { allowInputRequired: true }
        )
      ).rejects.toThrow();
      await client.close();

      const lines = harness.logLines().slice(since);
      expect(events(lines, 'mcp.request_state_rejected')).toEqual([]);
      const failures = events(lines, 'failure');
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        level: 50,
        error_class: 'TypeError',
      });
      await expect(
        harness.repository.find_by_id_for_owner(WIDGET_A_ID, 'user-a')
      ).resolves.not.toBeNull();
    } finally {
      await harness.close();
    }
  });

  describe('legacy client input is not a fault', () => {
    it.each([
      [
        'a JSON-RPC result the server never asked for (no protocol header)',
        {},
        { jsonrpc: '2.0', id: 99, result: {} },
      ],
      [
        'a JSON-RPC result, 2025-06-18',
        { 'mcp-protocol-version': LEGACY },
        { jsonrpc: '2.0', id: 99, result: {} },
      ],
      [
        'a JSON-RPC result, 2025-03-26',
        { 'mcp-protocol-version': '2025-03-26' },
        { jsonrpc: '2.0', id: 7, result: {} },
      ],
      [
        'a JSON-RPC error response',
        {},
        {
          jsonrpc: '2.0',
          id: 'x7',
          error: { code: -32000, message: 'client says no' },
        },
      ],
      [
        'a progress notification for an unknown token',
        {},
        {
          jsonrpc: '2.0',
          method: 'notifications/progress',
          params: { progressToken: 'unknown-token', progress: 1 },
        },
      ],
    ])(
      '%s: one warn line, no failure, nothing at error',
      async (_name, headers, body) => {
        const harness = await app_with_factory();
        try {
          const { status, lines } = await post(
            harness,
            headers,
            JSON.stringify(body)
          );
          expect(status).toBe(202);
          expect(events(lines, 'failure')).toEqual([]);
          expect(lines.some((l) => Number(l['level']) >= 50)).toBe(false);
          const warned = lines.filter((l) =>
            ['mcp.client_rejection', 'mcp.sdk_error'].includes(
              String(l['event'])
            )
          );
          expect(warned).toHaveLength(1);
          expect(warned[0]).toMatchObject({ level: 40 });
        } finally {
          await harness.close();
        }
      }
    );
  });
});

/** A legacy-leg JSON-RPC request body. */
function legacy(
  method: string,
  params: Record<string, unknown>,
  id = 1
): string {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params });
}

describe('every app callback the factory registers is guarded: one failure at error each, no raw text to the caller [MCP-NFR-OBS-0004]', () => {
  const PLANTED = 'planted-callback-fault-text';
  const thrower = (): never => {
    throw new Error(PLANTED);
  };

  async function wiring_app(): Promise<McpTestHarness> {
    mockScopeFault.message = PLANTED;
    probes.tool = thrower;
    probes.resource = thrower;
    probes.template_list = thrower;
    probes.prompt = thrower;
    // A notification handler is not a registrar primitive. The dispatch
    // check sends an unlisted method to the empty server, so the probe
    // uses a method it lets through.
    return app_with_factory((server) => {
      server.server.setNotificationHandler(
        'notifications/initialized',
        thrower
      );
    });
  }

  it.each([
    [
      'a tool handler',
      legacy('tools/call', { name: 'probe.tool', arguments: {} }),
    ],
    [
      'a scope challenge resolver',
      legacy('tools/call', { name: 'probe.scope', arguments: {} }),
    ],
    [
      'a resource handler',
      legacy('resources/read', { uri: 'probe://resource' }),
    ],
    ['a ResourceTemplate list callback', legacy('resources/list', {})],
    ['a prompt handler', legacy('prompts/get', { name: 'probe.prompt' })],
    [
      'a notification handler',
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      }),
    ],
  ])(
    '%s that throws logs exactly one failure at error, and the caller never sees its text',
    async (_name, payload) => {
      const harness = await wiring_app();
      try {
        const token = await harness.mintToken({
          sub: 'user-a',
          scope: 'widgets:read probe_scope:read',
        });
        const since = harness.logLines().length;
        const response = await harness.fastify.inject({
          method: 'POST',
          url: '/mcp',
          headers: {
            ...JSON_HEADERS,
            authorization: `Bearer ${token}`,
            'mcp-protocol-version': LEGACY,
          },
          payload,
        });
        // A notification is answered before its handler runs.
        await new Promise((resolve) => setTimeout(resolve, 50));
        const lines = harness.logLines().slice(since);

        const failures = events(lines, 'failure');
        expect(failures).toHaveLength(1);
        expect(failures[0]).toMatchObject({ level: 50, error_class: 'Error' });
        expect(events(lines, 'mcp.sdk_error')).toEqual([]);
        expect(events(lines, 'mcp.client_rejection')).toEqual([]);
        expect(response.body).not.toContain(PLANTED);
        expect(JSON.stringify(lines)).not.toContain(PLANTED);
      } finally {
        await harness.close();
      }
    }
  );
});

describe('round 9 probes [MCP-NFR-OBS-0002, MCP-NFR-OBS-0004]', () => {
  it('an SDK error reported while the SDK answers normally logs one warn line at once (the SDK-internal fault residual)', async () => {
    probes.report = (server: McpServer) => {
      server.server.onerror?.(new Error('planted SDK-internal fault'));
      return Promise.resolve({ content: [] });
    };
    const harness = await app_with_factory();
    try {
      const { status, lines } = await post(
        harness,
        { 'mcp-protocol-version': LEGACY },
        legacy('tools/call', { name: 'probe.report', arguments: {} })
      );
      expect(status).toBe(200);
      expect(events(lines, 'failure')).toEqual([]);
      expect(events(lines, 'mcp.sdk_error')).toHaveLength(1);
      expect(events(lines, 'mcp.sdk_error')[0]).toMatchObject({ level: 40 });
    } finally {
      await harness.close();
    }
  });

  it('an SDK error is logged even when the client disconnects before the response finishes', async () => {
    let reported!: () => void;
    const reportedOnce = new Promise<void>((resolve) => {
      reported = resolve;
    });
    probes.slow = async (server: McpServer) => {
      server.server.onerror?.(new Error('planted SDK-internal fault'));
      reported();
      await new Promise((resolve) => setTimeout(resolve, 800));
      return { content: [] };
    };
    const harness = await app_with_factory();
    try {
      await harness.fastify.listen({ port: 0, host: '127.0.0.1' });
      const address = harness.fastify.server.address();
      const port =
        typeof address === 'object' && address !== null ? address.port : 0;
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:read',
      });
      const since = harness.logLines().length;
      const request = http.request({
        host: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          ...JSON_HEADERS,
          host: 'localhost',
          authorization: `Bearer ${token}`,
          'mcp-protocol-version': LEGACY,
        },
      });
      request.on('error', () => undefined);
      request.end(legacy('tools/call', { name: 'probe.slow', arguments: {} }));
      await reportedOnce;
      request.destroy();
      await new Promise((resolve) => setTimeout(resolve, 1200));

      const lines = harness.logLines().slice(since);
      expect(events(lines, 'mcp.sdk_error')).toHaveLength(1);
    } finally {
      await harness.close();
    }
  });
});
