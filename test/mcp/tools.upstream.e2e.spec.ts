import { UpstreamError } from '@/upstream/example-directory/example-directory.client';

import { connect_mcp_client } from './support/mcp-client';
import {
  build_mcp_test_app,
  type McpTestHarness,
} from './support/mcp-test-app';

describe('upstream.lookup tool', () => {
  let harness: McpTestHarness;

  beforeEach(async () => {
    harness = await build_mcp_test_app();
  });

  afterEach(async () => {
    await harness.close();
  });

  it('returns structuredContent matching the outputSchema on a match [MCP-FR-0003]', async () => {
    harness.directoryClient.lookup.mockResolvedValue({
      id: 'd-1',
      name: 'Espresso cup',
      description: 'A small cup',
    });
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'upstream:read',
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });

    const result = await client.callTool({
      name: 'upstream.lookup',
      arguments: { query: 'espresso' },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      item: { id: 'd-1', name: 'Espresso cup', description: 'A small cup' },
    });
    // ADR-MCP-0011 Amendment A1: the trace id is no longer an argument —
    // the client reads it from request-scoped context instead.
    expect(harness.directoryClient.lookup).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'user-a' }),
      'espresso'
    );
    await client.close();
  });

  it('returns a null item with no error when nothing matches', async () => {
    harness.directoryClient.lookup.mockResolvedValue(null);
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'upstream:read',
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });

    const result = await client.callTool({
      name: 'upstream.lookup',
      arguments: { query: 'nothing' },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({ item: null });
    await client.close();
  });

  it('maps an upstream failure to a safe isError message, never the upstream body', async () => {
    harness.directoryClient.lookup.mockRejectedValue(
      new UpstreamError('upstream directory service returned an error')
    );
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'upstream:read',
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });

    const result = await client.callTool({
      name: 'upstream.lookup',
      arguments: { query: 'anything' },
    });

    expect(result.isError).toBe(true);
    const block = result.content[0];
    const text = block?.type === 'text' ? block.text : '';
    expect(text).toMatch(/unavailable/i);
    await client.close();
  });

  it('never receives the caller MCP token — the client gets the verified caller and the query only [MCP-NFR-SEC-0006]', async () => {
    harness.directoryClient.lookup.mockResolvedValue(null);
    const token = await harness.mintToken({
      sub: 'user-a',
      scope: 'upstream:read',
    });
    const { client } = await connect_mcp_client(harness.fastify, { token });

    await client.callTool({
      name: 'upstream.lookup',
      arguments: { query: 'q' },
    });

    expect(harness.directoryClient.lookup).toHaveBeenCalledTimes(1);
    const args = harness.directoryClient.lookup.mock.calls[0] as unknown[];
    expect(args[1]).toBe('q');
    expect(JSON.stringify(args)).not.toContain(token);
    await client.close();
  });
});
