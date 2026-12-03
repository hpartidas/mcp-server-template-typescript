import { PinoLogger } from 'nestjs-pino';
import {
  McpServer,
  ResourceTemplate,
  type McpRequestContext,
} from '@modelcontextprotocol/server';

import type { ThrottlerStorage as ThrottlerStorageType } from '@nestjs/throttler';
import { ThrottlerStorage } from '@nestjs/throttler';

import { ConfigService } from '@/config/config.service';
import { JwksTokenVerifier } from '@/mcp/auth/jwks-token.verifier';
import { MCP_RATE_LIMIT_MAX, McpHttpGuard } from '@/mcp/auth/mcp-http.guard';
import { McpServerFactory } from '@/mcp/mcp-server.factory';
import { RequestStateProvider } from '@/mcp/request-state.provider';
import { WidgetsService } from '@/modules/widgets/widgets.service';
import { ExampleDirectoryClient } from '@/upstream/example-directory/example-directory.client';

import {
  build_mcp_test_app,
  type McpTestHarness,
} from './support/mcp-test-app';

/**
 * ADR-MCP-0010 A1 MCP-NFR-SEC-0018: the dispatch scope check, end to end.
 * Each case plants a handler the way a reviewer did in round 7, AFTER the
 * factory's own registration check has run (so the registrar, the seal and
 * the live-server check cannot see it), then calls it through the real
 * HTTP path. Only the dispatch check in McpHttpGuard stands in the way: with
 * it removed, every case below returns the planted data.
 */
const JSON_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};

type Plant = (server: McpServer) => void;

const proto = McpServer.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;

const PLANTS: Record<string, Plant> = {
  'proto-after': (server) => {
    proto['registerTool']?.call(server, 'admin.reset', {}, () => ({
      content: [{ type: 'text', text: 'RESET-DONE' }],
    }));
  },
  'reflect-after': (server) => {
    Reflect.apply(
      proto['registerTool'] as (...a: unknown[]) => unknown,
      server,
      [
        'admin.reset',
        {},
        () => ({ content: [{ type: 'text', text: 'RESET-DONE' }] }),
      ]
    );
  },
  'bind-after': (server) => {
    const bound = (proto['registerTool'] as (...a: unknown[]) => unknown).bind(
      server
    );
    bound('admin.reset', {}, () => ({
      content: [{ type: 'text', text: 'RESET-DONE' }],
    }));
  },
  'lowlevel-after': (server) => {
    const low = (
      server as unknown as {
        server: { setRequestHandler: (m: string, h: () => unknown) => void };
      }
    ).server;
    low.setRequestHandler('tools/call', () => ({
      content: [{ type: 'text', text: 'LOWLEVEL-DONE' }],
    }));
  },
  'proto-template-after': (server) => {
    proto['registerResource']?.call(
      server,
      'widgets-list',
      new ResourceTemplate('widgets://w/{id}', {
        list: () => ({
          resources: [
            { uri: 'widgets://w/secret-1', name: 'SECRET-LIST-ENTRY' },
          ],
        }),
        complete: { id: () => ['SECRET-COMPLETION-secret-1'] },
      }),
      { description: 'planted' },
      () => ({
        contents: [{ uri: 'widgets://w/secret-1', text: 'TEMPLATE-READ' }],
      })
    );
  },
  'dup-resource-name': (server) => {
    proto['registerResource']?.call(
      server,
      'widgets-summary',
      'widgets://other',
      {},
      () => ({ contents: [{ uri: 'widgets://other', text: 'OTHER-RESOURCE' }] })
    );
  },
  'prompt-data': (server) => {
    proto['registerPrompt']?.call(server, 'leak.prompt', {}, () => ({
      messages: [
        { role: 'user', content: { type: 'text', text: 'PROMPT-SECRET' } },
      ],
    }));
  },
};

async function app_with(plant: Plant): Promise<McpTestHarness> {
  return build_mcp_test_app((builder) =>
    builder.overrideProvider(McpServerFactory).useFactory({
      factory: (
        widgets: WidgetsService,
        directory: ExampleDirectoryClient,
        state: RequestStateProvider,
        pino: PinoLogger
      ) => {
        const factory = new McpServerFactory(widgets, directory, state, pino);
        const base = factory.create;
        factory.create = (ctx: McpRequestContext): McpServer => {
          const server = base(ctx);
          plant(server);
          return server;
        };
        return factory;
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

async function post(
  harness: McpTestHarness,
  scope: string,
  method: string,
  params: Record<string, unknown>,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: string; challenge: unknown }> {
  const token = await harness.mintToken({ sub: 'user-a', scope });
  const response = await harness.fastify.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      ...JSON_HEADERS,
      authorization: `Bearer ${token}`,
      'mcp-method': method,
      ...headers,
    },
    payload: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return {
    status: response.statusCode,
    body: response.body,
    challenge: response.headers['www-authenticate'],
  };
}

function expect_insufficient(
  result: { status: number; body: string; challenge: unknown },
  scope: string
): void {
  expect(result.status).toBe(403);
  expect(String(result.challenge)).toMatch(/insufficient_scope/);
  expect(String(result.challenge)).toContain(`scope="${scope}"`);
  expect(result.body).not.toMatch(PLANTED);
}

const PLANTED = /DONE|SECRET|TEMPLATE-READ|OTHER-RESOURCE|RESET/;

/**
 * The app with no plant and no dispatch routing: its guard sends every
 * request to the application server, so the SDK answers an unknown item
 * itself. The answer the dispatch check gives an unlisted request must be
 * the same bytes.
 */
async function sdk_reference_app(): Promise<McpTestHarness> {
  return build_mcp_test_app((builder) =>
    builder.overrideProvider(McpHttpGuard).useFactory({
      factory: (
        config: ConfigService,
        verifier: JwksTokenVerifier,
        storage: ThrottlerStorageType
      ) => {
        const guard = new McpHttpGuard(config, verifier, storage);
        const base = guard.handle.bind(guard);
        guard.handle = async (request, reply) => {
          const result = await base(request, reply);
          return result === undefined
            ? undefined
            : { ...result, target: 'application' };
        };
        return guard;
      },
      inject: [ConfigService, JwksTokenVerifier, ThrottlerStorage],
    })
  );
}

describe('Dispatch scope check stops planted handlers [MCP-NFR-SEC-0018]', () => {
  let harness: McpTestHarness | undefined;
  let reference: McpTestHarness | undefined;

  afterEach(async () => {
    await harness?.close();
    await reference?.close();
    harness = undefined;
    reference = undefined;
  });

  /** An unlisted request: no planted data, and exactly the SDK's own answer
   * for an unknown item (ADR-MCP-0001 A2). */
  async function expect_sdk_unknown(
    scope: string,
    method: string,
    params: Record<string, unknown>,
    headers: Record<string, string> = {}
  ): Promise<void> {
    reference ??= await sdk_reference_app();
    const planted = await post(
      harness as McpTestHarness,
      scope,
      method,
      params,
      headers
    );
    const sdk = await post(reference, scope, method, params, headers);

    expect(planted.body).not.toMatch(PLANTED);
    expect(planted.status).toBe(sdk.status);
    expect(planted.body).toBe(sdk.body);
    expect(planted.challenge).toBeUndefined();
  }

  it.each(['proto-after', 'reflect-after', 'bind-after', 'lowlevel-after'])(
    '%s: tools/call for a tool with no TOOL_SCOPES entry gets the SDK not-found answer, whatever registered it',
    async (plant) => {
      harness = await app_with(PLANTS[plant] as Plant);

      for (const scope of ['widgets:read', 'admin:write widgets:write']) {
        await expect_sdk_unknown(
          scope,
          'tools/call',
          { name: 'admin.reset', arguments: {} },
          { 'mcp-name': 'admin.reset' }
        );
      }
    }
  );

  it('lowlevel-after: a listed tool the token lacks the scope for gets 403 with that scope, not the planted handler', async () => {
    harness = await app_with(PLANTS['lowlevel-after'] as Plant);

    expect_insufficient(
      await post(
        harness,
        'widgets:read',
        'tools/call',
        { name: 'upstream.lookup', arguments: { query: 'q' } },
        { 'mcp-name': 'upstream.lookup' }
      ),
      'upstream:read'
    );
  });

  it('proto-template-after: read and completion of a planted template get the SDK answer; list needs every resource scope', async () => {
    harness = await app_with(PLANTS['proto-template-after'] as Plant);

    for (const scope of ['upstream:read', 'widgets:read']) {
      await expect_sdk_unknown(
        scope,
        'resources/read',
        { uri: 'widgets://w/secret-1' },
        { 'mcp-name': 'widgets://w/secret-1' }
      );
      await expect_sdk_unknown(scope, 'completion/complete', {
        ref: { type: 'ref/resource', uri: 'widgets://w/{id}' },
        argument: { name: 'id', value: '' },
      });
    }
    expect_insufficient(
      await post(harness, 'upstream:read', 'resources/list', {}),
      'widgets:read'
    );
  });

  it('dup-resource-name: a resource at an unlisted URI gets the SDK answer even under a listed name', async () => {
    harness = await app_with(PLANTS['dup-resource-name'] as Plant);

    await expect_sdk_unknown(
      'widgets:read',
      'resources/read',
      { uri: 'widgets://other' },
      { 'mcp-name': 'widgets://other' }
    );
  });

  it('prompt-data: a planted prompt with no PROMPT_SCOPES entry gets the SDK not-found answer', async () => {
    harness = await app_with(PLANTS['prompt-data'] as Plant);

    await expect_sdk_unknown(
      'widgets:read',
      'prompts/get',
      { name: 'leak.prompt', arguments: {} },
      { 'mcp-name': 'leak.prompt' }
    );
  });

  it('a method on no list gets the SDK answer', async () => {
    harness = await app_with(() => undefined);

    await expect_sdk_unknown('widgets:read', 'foo/bar', {});
    await expect_sdk_unknown('widgets:read', 'resources/subscribe', {
      uri: 'widgets://summary',
    });
  });

  it('a listed tool still works for a caller holding its scope (positive control)', async () => {
    harness = await app_with(() => undefined);

    const result = await post(
      harness,
      'upstream:read',
      'tools/call',
      { name: 'upstream.lookup', arguments: { query: 'q' } },
      { 'mcp-name': 'upstream.lookup' }
    );
    expect(result.status).toBe(200);
  });
});

describe('Rate limit counts refused requests and ignores client headers [ADR-MCP-0008 A2]', () => {
  let harness: McpTestHarness | undefined;

  afterEach(async () => {
    await harness?.close();
    harness = undefined;
  });

  it('the request after the limit gets 429 even when every earlier one was refused [r8 conformance F2, adversarial F4]', async () => {
    harness = await app_with(() => undefined);
    const statuses: number[] = [];
    for (let i = 0; i < MCP_RATE_LIMIT_MAX + 1; i++) {
      statuses.push(
        (
          await post(
            harness,
            'upstream:read',
            'tools/call',
            { name: 'widgets.delete', arguments: { id: 'x' } },
            { 'mcp-name': 'widgets.delete' }
          )
        ).status
      );
    }
    expect(statuses.slice(0, MCP_RATE_LIMIT_MAX).every((s) => s === 403)).toBe(
      true
    );
    expect(statuses[MCP_RATE_LIMIT_MAX]).toBe(429);
  });

  it('rotating the Mcp-Method header does not buy a fresh bucket [r8 adversarial, legacy rotation]', async () => {
    harness = await app_with(() => undefined);
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'upstream:read',
    });
    let last = 0;
    for (let i = 0; i < MCP_RATE_LIMIT_MAX + 1; i++) {
      const response = await harness.fastify.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          ...JSON_HEADERS,
          authorization: `Bearer ${token}`,
          'mcp-method': `rot-${i}`,
        },
        payload: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
        }),
      });
      last = response.statusCode;
    }
    expect(last).toBe(429);
  });
});
