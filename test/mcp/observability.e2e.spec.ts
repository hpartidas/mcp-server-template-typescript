import {
  build_mcp_test_app,
  type McpTestHarness,
} from './support/mcp-test-app';
import { connect_mcp_client } from './support/mcp-client';
import { WIDGET_A_ID } from './support/fixtures';

const JSON_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};

/** Every captured line whose event is `mcp.request`, from index `since`
 * onward — the real MCP client issues its own `server/discover` request on
 * connect, which is a separate request with its own (correctly single)
 * line; tests that connect a client take a `since` baseline right after
 * connecting so "exactly one" means exactly one for the call under test. */
function mcp_request_lines(
  harness: McpTestHarness,
  since = 0
): Record<string, unknown>[] {
  return harness
    .logLines()
    .slice(since)
    .filter((line) => line['event'] === 'mcp.request');
}

/**
 * ADR-MCP-0011 MCP-NFR-OBS-0001: one `mcp.request` summary log line per
 * request to /mcp, for every outcome — success, every business/protocol
 * failure class, and every rejection an earlier layer (Origin/Host, the
 * auth guard) answers before the SDK handler ever runs.
 */
describe('mcp.request summary logging [MCP-NFR-OBS-0001]', () => {
  let harness: McpTestHarness;

  beforeEach(async () => {
    harness = await build_mcp_test_app();
    harness.repository.seed(WIDGET_A_ID, 'gizmo', 'user:user-a');
  });

  afterEach(async () => {
    await harness.close();
  });

  it('logs exactly one mcp.request line with outcome ok on a successful tool call', async () => {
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
    expect(result.isError).not.toBe(true);
    await client.close();

    const lines = mcp_request_lines(harness, since);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      mcp_method: 'tools/call',
      mcp_name: 'widgets.get',
      outcome: 'ok',
      http_status: 200,
      actor_id: 'user-a',
      auth_id: 'user-a',
      actor_type: 'user',
      level: 30, // pino info
    });
    expect(typeof lines[0]?.['trace_id']).toBe('string');
    expect(typeof lines[0]?.['duration_ms']).toBe('number');
    expect(lines[0]).not.toHaveProperty('jsonrpc_code');
  });

  it('logs exactly one mcp.request line with outcome input_required on the first widgets.delete call', async () => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:write',
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });
    const since = harness.logLines().length;

    await client.request(
      {
        method: 'tools/call',
        params: { name: 'widgets.delete', arguments: { id: WIDGET_A_ID } },
      },
      { allowInputRequired: true }
    );
    await client.close();

    const lines = mcp_request_lines(harness, since);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      mcp_method: 'tools/call',
      mcp_name: 'widgets.delete',
      outcome: 'input_required',
      http_status: 200,
      level: 30,
    });
  });

  it('logs exactly one mcp.request line with outcome is_error on a safe business failure', async () => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read',
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });
    const since = harness.logLines().length;

    const result = await client.callTool({
      name: 'widgets.get',
      arguments: { id: 'does-not-exist' },
    });
    expect(result.isError).toBe(true);
    await client.close();

    const lines = mcp_request_lines(harness, since);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      mcp_method: 'tools/call',
      mcp_name: 'widgets.get',
      outcome: 'is_error',
      http_status: 200,
      level: 30,
    });
  });

  it('logs exactly one mcp.request line with outcome jsonrpc_error and the real jsonrpc_code on a protocol-level failure', async () => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read',
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });
    const since = harness.logLines().length;

    // A prompt call with its required argument missing: the SDK answers
    // with a JSON-RPC error. (An unknown tool no longer reaches the SDK:
    // the dispatch scope check refuses it with 403, ADR-MCP-0010 A1.)
    await expect(
      client.getPrompt({ name: 'widgets.explain', arguments: {} })
    ).rejects.toThrow();
    await client.close();

    const lines = mcp_request_lines(harness, since);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      mcp_method: 'prompts/get',
      mcp_name: 'widgets.explain',
      outcome: 'jsonrpc_error',
      http_status: 200,
      level: 30,
    });
    expect(typeof lines[0]?.['jsonrpc_code']).toBe('number');
  });

  it('logs exactly one mcp.request line at warn for a missing-token 401 rejection, with no principal fields', async () => {
    const response = await harness.fastify.inject({
      method: 'POST',
      url: '/mcp',
      headers: JSON_HEADERS,
      payload: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
      }),
    });
    expect(response.statusCode).toBe(401);

    const lines = mcp_request_lines(harness);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      outcome: 'jsonrpc_error',
      http_status: 401,
      level: 40, // pino warn — ADR-MCP-0011 MCP-NFR-OBS-0002
    });
    expect(lines[0]).not.toHaveProperty('actor_id');
    expect(lines[0]).not.toHaveProperty('auth_id');
    expect(lines[0]).not.toHaveProperty('actor_type');
    expect(lines[0]).not.toHaveProperty('jsonrpc_code');
  });

  it('logs exactly one mcp.request line at warn for a 405 (GET /mcp)', async () => {
    const response = await harness.fastify.inject({
      method: 'GET',
      url: '/mcp',
    });
    expect(response.statusCode).toBe(405);

    const lines = mcp_request_lines(harness);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      mcp_method: 'GET',
      outcome: 'jsonrpc_error',
      jsonrpc_code: -32000,
      http_status: 405,
      level: 40,
    });
  });

  it('never logs tool arguments, results, or the caller token in the mcp.request line [MCP-NFR-SEC-0010]', async () => {
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'widgets:read',
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });
    const since = harness.logLines().length;

    await client.callTool({
      name: 'widgets.get',
      arguments: { id: WIDGET_A_ID },
    });
    await client.close();

    const lines = mcp_request_lines(harness, since);
    expect(lines).toHaveLength(1);
    const serialized = JSON.stringify(lines[0]);
    expect(serialized).not.toContain(token);
    expect(serialized).not.toContain('gizmo'); // the widget name — a tool result field
    expect(lines[0]).not.toHaveProperty('arguments');
    expect(lines[0]).not.toHaveProperty('result');
    expect(lines[0]).not.toHaveProperty('structuredContent');
  });
});
