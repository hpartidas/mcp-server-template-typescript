import type { TestingModuleBuilder } from '@nestjs/testing';
import type { PinoLogger } from 'nestjs-pino';

import { UpstreamHttpClient } from '@/upstream/upstream-http.client';

import { ConfigService } from '@/config/config.service';
import type { VerifiedCaller } from '@/mcp/auth/verified-caller';
import {
  CALLER_SUBJECT_HEADER,
  CALLER_TENANT_HEADER,
  CALLER_KIND_HEADER,
  ExampleDirectoryClient,
} from '@/upstream/example-directory/example-directory.client';

import { WIDGET_A_ID } from './support/fixtures';
import { connect_mcp_client } from './support/mcp-client';
import {
  build_mcp_test_app,
  type McpTestHarness,
} from './support/mcp-test-app';

/**
 * End-to-end cases for ADR-MCP-0009 A1 and ADR-MCP-0010 A1, through the
 * real McpModule, McpHttpGuard, verifier and SDK handler.
 */

const JSON_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};

function widgets_get_payload(): string {
  return JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'widgets.get', arguments: { id: WIDGET_A_ID } },
  });
}

async function post_widgets_get(
  harness: McpTestHarness,
  token: string
): Promise<{
  statusCode: number;
  headers: Record<string, unknown>;
  body: string;
}> {
  const response = await harness.fastify.inject({
    method: 'POST',
    url: '/mcp',
    headers: { ...JSON_HEADERS, authorization: `Bearer ${token}` },
    payload: widgets_get_payload(),
  });
  return {
    statusCode: response.statusCode,
    headers: response.headers,
    body: response.body,
  };
}

/** Replace ConfigService with the real parsed config plus overrides. */
function with_config(
  overrides: Partial<ConfigService['config']>
): (builder: TestingModuleBuilder) => TestingModuleBuilder {
  return (builder) =>
    builder.overrideProvider(ConfigService).useValue({
      config: { ...new ConfigService().config, ...overrides },
    });
}

describe('Access token typ [MCP-NFR-SEC-0016]', () => {
  let harness: McpTestHarness;

  beforeEach(async () => {
    harness = await build_mcp_test_app();
    harness.repository.seed(WIDGET_A_ID, 'gizmo', 'user:user-a');
  });

  afterEach(async () => {
    await harness.close();
  });

  it('rejects a token with typ JWT (for example an ID token) with 401 and never reaches a tool', async () => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read',
      typ: 'JWT',
    });

    const find = jest.spyOn(harness.repository, 'find_by_id_for_owner');

    const response = await post_widgets_get(harness, token);

    expect(response.statusCode).toBe(401);
    expect(response.headers['www-authenticate']).toMatch(
      /error="invalid_token"/
    );
    expect(find).not.toHaveBeenCalled();
  });

  it('rejects a token with no typ header with 401', async () => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read',
      typ: null,
    });

    const response = await post_widgets_get(harness, token);

    expect(response.statusCode).toBe(401);
  });

  it('accepts typ application/at+jwt (positive control)', async () => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read',
      typ: 'application/at+jwt',
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });

    const result = await client.callTool({
      name: 'widgets.get',
      arguments: { id: WIDGET_A_ID },
    });

    expect(result.isError).not.toBe(true);
    await client.close();
  });
});

describe('Scope hierarchy, write implies read [MCP-NFR-SEC-0018]', () => {
  let harness: McpTestHarness;

  beforeEach(async () => {
    harness = await build_mcp_test_app();
    harness.repository.seed(WIDGET_A_ID, 'gizmo', 'user:user-a');
  });

  afterEach(async () => {
    await harness.close();
  });

  it('lets a token holding only widgets:write call a tool that requires widgets:read', async () => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:write',
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });

    const result = await client.callTool({
      name: 'widgets.get',
      arguments: { id: WIDGET_A_ID },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ id: WIDGET_A_ID });
    await client.close();
  });

  it.each([
    'other:write',
    'widgets:x:write',
    'Widgets:write',
    'widgets:WRITE',
    'widgets:write2',
  ])(
    'answers 403 insufficient_scope for a token holding only %s',
    async (scope) => {
      const token = await harness.mintToken({ sub: 'user-a', scope });

      const response = await post_widgets_get(harness, token);

      expect(response.statusCode).toBe(403);
      expect(response.headers['www-authenticate']).toMatch(
        /insufficient_scope/
      );
      expect(response.headers['www-authenticate']).toMatch(
        /scope="widgets:read"/
      );
    }
  );
});

describe('Tenant from the token [MCP-NFR-SEC-0019]', () => {
  let harness: McpTestHarness;

  beforeEach(async () => {
    harness = await build_mcp_test_app(
      with_config({ authTenantClaim: 'org_id' })
    );
    harness.repository.seed(WIDGET_A_ID, 'gizmo', 'user:user-a');
  });

  afterEach(async () => {
    await harness.close();
  });

  it('answers 403 {"error":"not_linked"} with no scope challenge for a token without the claim, and no tool runs', async () => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read',
    });

    const find = jest.spyOn(harness.repository, 'find_by_id_for_owner');

    const response = await post_widgets_get(harness, token);

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toEqual({ error: 'not_linked' });
    expect(response.headers['www-authenticate']).toBeUndefined();
    expect(find).not.toHaveBeenCalled();
  });

  it.each([
    ['an array', ['victim-org']],
    ['a number', 42],
    ['an object', { id: 'victim-org' }],
    ['a boolean', true],
  ])('answers 403 not_linked when the claim is %s', async (_label, value) => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read',
      claims: { org_id: value },
    });

    const response = await post_widgets_get(harness, token);

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toEqual({ error: 'not_linked' });
  });

  it('lets a token with a valid tenant through to the tool (positive control)', async () => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read',
      claims: { org_id: 'org-a' },
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });

    const result = await client.callTool({
      name: 'widgets.get',
      arguments: { id: WIDGET_A_ID },
    });

    expect(result.isError).not.toBe(true);
    await client.close();
  });

  it('acts for the token tenant even when request _meta names another tenant', async () => {
    harness.directoryClient.lookup.mockResolvedValue(null);
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'upstream:read',
      claims: { org_id: 'org-a' },
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });

    await client.callTool({
      name: 'upstream.lookup',
      arguments: { query: 'q' },
      _meta: { tenant: 'org-b', org_id: 'org-b', tenantId: 'org-b' },
    });

    const [caller] = harness.directoryClient.lookup.mock.calls[0] as [
      VerifiedCaller,
    ];
    expect(caller.tenant).toBe('org-a');
    expect(caller.subject).toBe('user-a');
    await client.close();
  });

  it('acts for the token tenant when a tool argument and _meta both name another tenant', async () => {
    harness.directoryClient.lookup.mockResolvedValue(null);
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'upstream:read',
      claims: { org_id: 'org-a' },
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });

    const result = await client.callTool({
      name: 'upstream.lookup',
      arguments: {
        query: 'q',
        tenant: 'org-b',
        tenantId: 'org-b',
        org_id: 'org-b',
      },
      _meta: { tenant: 'org-b' },
    });
    await client.close();

    // The input schema has no tenant field, so the extra arguments are
    // stripped and the tool runs for the token tenant only.
    expect(result.isError).not.toBe(true);
    const calls = harness.directoryClient.lookup.mock.calls as [
      VerifiedCaller,
      string,
    ][];
    expect(calls).toHaveLength(1);
    const [[caller, query]] = calls as [[VerifiedCaller, string]];
    expect(caller.tenant).toBe('org-a');
    expect(query).toBe('q');
    expect(JSON.stringify(calls)).not.toContain('org-b');
  });
});

describe('Owner key separates users from clients [MCP-FR-0011]', () => {
  let harness: McpTestHarness;

  beforeEach(async () => {
    harness = await build_mcp_test_app();
    harness.repository.seed(WIDGET_A_ID, 'gizmo', 'user:alice');
  });

  afterEach(async () => {
    await harness.close();
  });

  it('does not let a machine token with sub=client_id=alice read the widget owned by human sub=alice', async () => {
    const human = await harness.mintToken({
      sub: 'alice',
      scope: 'widgets:read',
    });
    const machine = await harness.mintToken({
      sub: 'alice',
      scope: 'widgets:read',
      claims: { client_id: 'alice' },
    });

    const results = [];
    for (const token of [human, machine]) {
      const { client } = await connect_mcp_client(harness.fastify, { token });
      results.push(
        await client.callTool({
          name: 'widgets.get',
          arguments: { id: WIDGET_A_ID },
        })
      );
      await client.close();
    }

    expect(results[0]?.isError).not.toBe(true);
    expect(results[1]?.isError).toBe(true);
  });

  it('does not let client_id=alice read the widget owned by sub=alice', async () => {
    const userToken = await harness.mintToken({
      sub: 'alice',
      scope: 'widgets:read',
    });
    const clientToken = await harness.mintToken({
      sub: null,
      scope: 'widgets:read',
      claims: { client_id: 'alice' },
    });

    const asUser = await connect_mcp_client(harness.fastify, {
      token: userToken,
    });
    const userResult = await asUser.client.callTool({
      name: 'widgets.get',
      arguments: { id: WIDGET_A_ID },
    });
    await asUser.client.close();
    const asClient = await connect_mcp_client(harness.fastify, {
      token: clientToken,
    });
    const clientResult = await asClient.client.callTool({
      name: 'widgets.get',
      arguments: { id: WIDGET_A_ID },
    });
    await asClient.client.close();

    expect(userResult.isError).not.toBe(true);
    expect(clientResult.isError).toBe(true);
  });
});

describe('Upstream calls carry the verified caller [MCP-FR-0011]', () => {
  interface RecordedRequest {
    url: URL;
    headers: Record<string, string>;
  }

  /** The real client, with only the global fetch replaced by a recorder. */
  function recording_client(
    config: ConfigService,
    recorded: RecordedRequest[]
  ): ExampleDirectoryClient {
    const pino = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    } as unknown as PinoLogger;
    jest.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      recorded.push({
        url: input as URL,
        headers: init?.headers as Record<string, string>,
      });
      return Promise.resolve(
        new Response(JSON.stringify({ item: null }), { status: 200 })
      );
    });
    return new ExampleDirectoryClient(
      config,
      new UpstreamHttpClient(config, pino)
    );
  }

  it.each([
    ['without a tenant', undefined],
    ['with a tenant', 'org-a'],
  ])(
    'names the token subject upstream, %s, with the server credential only',
    async (_label, tenant) => {
      const recorded: RecordedRequest[] = [];
      const harness = await build_mcp_test_app((builder) => {
        const base = with_config(
          tenant === undefined ? {} : { authTenantClaim: 'org_id' }
        )(builder);
        return base.overrideProvider(ExampleDirectoryClient).useFactory({
          factory: (config: ConfigService) =>
            recording_client(config, recorded),
          inject: [ConfigService],
        });
      });
      const token = await harness.mintToken({
        sub: 'known-subject-42',
        scope: 'upstream:read',
        ...(tenant === undefined ? {} : { claims: { org_id: tenant } }),
      });
      const { client } = await connect_mcp_client(harness.fastify, { token });

      const result = await client.callTool({
        name: 'upstream.lookup',
        arguments: { query: 'espresso' },
      });
      await client.close();
      await harness.close();

      expect(result.isError).not.toBe(true);
      expect(recorded).toHaveLength(1);
      const [request] = recorded as [RecordedRequest];
      expect(request.headers[CALLER_SUBJECT_HEADER]).toBe('known-subject-42');
      expect(request.headers[CALLER_TENANT_HEADER]).toBe(tenant);
      expect(request.headers[CALLER_KIND_HEADER]).toBe('user');
      expect(request.headers['Authorization']).toBe(
        `Bearer ${new ConfigService().config.upstreamApiKey}`
      );
      expect(JSON.stringify(request)).not.toContain(token);
    }
  );
});
