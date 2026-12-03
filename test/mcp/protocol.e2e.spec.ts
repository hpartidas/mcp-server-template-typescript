import { z } from 'zod';

import { connect_mcp_client } from './support/mcp-client';
import {
  build_mcp_test_app,
  type McpTestHarness,
} from './support/mcp-test-app';
import { WIDGET_A_ID } from './support/fixtures';

interface CacheableResult {
  cacheScope?: string;
  ttlMs?: number;
}

// Permissive — only the one field this suite asserts on.
const DiscoverResultSchema = z
  .object({ supportedVersions: z.array(z.string()).optional() })
  .passthrough();

describe('MCP protocol (ADR-MCP-0001)', () => {
  let harness: McpTestHarness;

  beforeEach(async () => {
    harness = await build_mcp_test_app();
  });

  afterEach(async () => {
    await harness.close();
  });

  it('GET /mcp returns 405 [MCP-FR-0001]', async () => {
    const response = await harness.fastify.inject({
      method: 'GET',
      url: '/mcp',
    });
    expect(response.statusCode).toBe(405);
  });

  it('DELETE /mcp returns 405 [MCP-FR-0001]', async () => {
    const response = await harness.fastify.inject({
      method: 'DELETE',
      url: '/mcp',
    });
    expect(response.statusCode).toBe(405);
  });

  it('GET and DELETE never require authentication — 405 comes back with no token [MCP-FR-0001]', async () => {
    const getResponse = await harness.fastify.inject({
      method: 'GET',
      url: '/mcp',
    });
    const deleteResponse = await harness.fastify.inject({
      method: 'DELETE',
      url: '/mcp',
    });
    expect(getResponse.statusCode).toBe(405);
    expect(deleteResponse.statusCode).toBe(405);
  });

  it('no response ever carries an Mcp-Session-Id header [MCP-FR-0001]', async () => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read',
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });

    await client.listTools();

    const response = await harness.fastify.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      payload: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.headers['mcp-session-id']).toBeUndefined();
    await client.close();
  });

  it('a tools/call with no prior request on the connection succeeds (no session handshake required) [MCP-FR-0001]', async () => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read',
    });
    harness.repository.seed(WIDGET_A_ID, 'gizmo', 'user:user-a');
    const { client } = await connect_mcp_client(harness.fastify, { token });

    // First request on this connection is directly a tools/call — no
    // initialize/session bootstrapping.
    const result = await client.callTool({
      name: 'widgets.get',
      arguments: { id: WIDGET_A_ID },
    });

    expect(result.isError).not.toBe(true);
    await client.close();
  });

  it('every tool declares title, description, inputSchema and outputSchema [MCP-FR-0003]', async () => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read widgets:write upstream:read',
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });

    const { tools } = await client.listTools();

    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(tool.title).toEqual(expect.any(String));
      expect(tool.description).toEqual(expect.any(String));
      expect(tool.inputSchema).toBeDefined();
      expect(tool.outputSchema).toBeDefined();
    }
    await client.close();
  });

  it('tools/list returns tools in the same, fixed order on every call [MCP-FR-0003]', async () => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read widgets:write upstream:read',
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });

    const first = await client.listTools();
    const second = await client.listTools();

    const namesA = first.tools.map((t) => t.name);
    const namesB = second.tools.map((t) => t.name);
    expect(namesA).toEqual([
      'widgets.get',
      'widgets.delete',
      'upstream.lookup',
    ]);
    expect(namesB).toEqual(namesA);
    await client.close();
  });

  it('a business failure returns isError with no stack trace, SQL, or upstream body in the content [MCP-FR-0003]', async () => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read',
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });

    const result = await client.callTool({
      name: 'widgets.get',
      arguments: { id: 'missing' },
    });

    expect(result.isError).toBe(true);
    const block = result.content[0];
    const text = block?.type === 'text' ? block.text : '';
    expect(text).not.toMatch(/at \w+\.|node_modules|SELECT |INSERT /);
    await client.close();
  });

  it('tools/list is always private — nothing in this template is safe for a shared cache [MCP-NFR-SEC-0002]', async () => {
    const tokenA = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read',
    });
    const tokenB = await harness.mintToken({
      sub: 'user-b',
      scope: 'widgets:read widgets:write upstream:read',
    });
    const { client: clientA } = await connect_mcp_client(harness.fastify, {
      token: tokenA,
    });
    const { client: clientB } = await connect_mcp_client(harness.fastify, {
      token: tokenB,
    });

    const resultA = (await clientA.listTools()) as unknown as CacheableResult;
    const resultB = (await clientB.listTools()) as unknown as CacheableResult;

    expect(resultA.cacheScope).toBe('private');
    expect(resultB.cacheScope).toBe('private');
    await clientA.close();
    await clientB.close();
  });

  it('a caller-dependent resource result is always private, and differs by caller [MCP-NFR-SEC-0002]', async () => {
    harness.repository.seed(WIDGET_A_ID, 'gizmo', 'user:user-a');
    const tokenA = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read',
    });
    const tokenB = await harness.mintToken({
      sub: 'user-b',
      scope: 'widgets:read',
    });
    const { client: clientA } = await connect_mcp_client(harness.fastify, {
      token: tokenA,
    });
    const { client: clientB } = await connect_mcp_client(harness.fastify, {
      token: tokenB,
    });

    const readA = await clientA.readResource({ uri: 'widgets://summary' });
    const readB = await clientB.readResource({ uri: 'widgets://summary' });

    const cacheableA = readA as unknown as CacheableResult;
    const cacheableB = readB as unknown as CacheableResult;
    expect(cacheableA.cacheScope).toBe('private');
    expect(cacheableB.cacheScope).toBe('private');

    const bodyA =
      (readA.contents[0] as { text: string } | undefined)?.text ?? '';
    const bodyB =
      (readB.contents[0] as { text: string } | undefined)?.text ?? '';
    expect(JSON.parse(bodyA)).toMatchObject({ count: 1 });
    expect(JSON.parse(bodyB)).toMatchObject({ count: 0 });
    await clientA.close();
    await clientB.close();
  });

  it('server/discover lists 2026-07-28 in supportedVersions [MCP-FR-0002]', async () => {
    const token = await harness.mintToken({ sub: 'user-a', scope: '' });
    const { client } = await connect_mcp_client(harness.fastify, { token });

    // Real client so the modern _meta envelope and MCP-Protocol-Version
    // header are sent exactly as the SDK requires.
    const result = (await client.request(
      { method: 'server/discover', params: {} },
      DiscoverResultSchema
    )) as { supportedVersions?: string[] };

    expect(result.supportedVersions).toContain('2026-07-28');
    await client.close();
  });
});
