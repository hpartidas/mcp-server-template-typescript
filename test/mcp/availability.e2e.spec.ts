import type { InputRequiredResult } from '@modelcontextprotocol/client';
import { isInputRequiredResult } from '@modelcontextprotocol/client';

import { connect_mcp_client } from './support/mcp-client';
import {
  build_mcp_test_app,
  type McpTestHarness,
} from './support/mcp-test-app';
import { WIDGET_A_ID } from './support/fixtures';
import { generate_test_keypair, type TestKeyPair } from './support/test-tokens';

/**
 * MCP-NFR-AVAIL-0001: no request — including the second round of an MRTR
 * exchange — may depend on state held in the memory of the instance that
 * served an earlier request. Proven here with two SEPARATE NestJS
 * applications (two separate `createMcpHandler` calls, two separate
 * `McpServer` factories) standing in for two replicas behind a round-robin
 * balancer, sharing only the requestState HMAC key (a config value, not
 * process memory) and the underlying widget row.
 */
describe('MRTR across two independently-built handler instances [MCP-NFR-AVAIL-0001]', () => {
  let keys: TestKeyPair;
  let instanceA: McpTestHarness;
  let instanceB: McpTestHarness;

  beforeEach(async () => {
    keys = await generate_test_keypair();
    instanceA = await build_mcp_test_app(undefined, keys);
    instanceB = await build_mcp_test_app(undefined, keys);
    instanceA.repository.seed(WIDGET_A_ID, 'gizmo', 'user:user-a');
    instanceB.repository.seed(WIDGET_A_ID, 'gizmo', 'user:user-a');
  });

  afterEach(async () => {
    await instanceA.close();
    await instanceB.close();
  });

  it('round two, served by instance B, completes the delete instance A started', async () => {
    const token = await instanceA.mintToken({
      sub: 'user-a',
      scope: 'widgets:write',
    });

    const { client: clientA } = await connect_mcp_client(instanceA.fastify, {
      token,
    });
    const first = (await clientA.request(
      {
        method: 'tools/call',
        params: { name: 'widgets.delete', arguments: { id: WIDGET_A_ID } },
      },
      { allowInputRequired: true }
    )) as unknown as InputRequiredResult;
    expect(isInputRequiredResult(first)).toBe(true);
    await clientA.close();

    const { client: clientB } = await connect_mcp_client(instanceB.fastify, {
      token,
    });
    const second = await clientB.request(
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
    );

    expect(second.isError).not.toBe(true);
    await expect(
      instanceB.repository.find_by_id_for_owner(WIDGET_A_ID, 'user:user-a')
    ).resolves.toBeNull();
    await clientB.close();
  });
});
