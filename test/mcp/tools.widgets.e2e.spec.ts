import type {
  CallToolResult,
  InputRequiredResult,
} from '@modelcontextprotocol/client';
import { isInputRequiredResult } from '@modelcontextprotocol/client';

import {
  build_mcp_test_app,
  type McpTestHarness,
} from './support/mcp-test-app';
import { connect_mcp_client } from './support/mcp-client';
import { WIDGET_A_ID, WIDGET_B_ID } from './support/fixtures';

describe('widgets.get and widgets.delete tools', () => {
  let harness: McpTestHarness;

  beforeEach(async () => {
    harness = await build_mcp_test_app();
    harness.repository.seed(WIDGET_A_ID, 'gizmo', 'user:user-a');
  });

  afterEach(async () => {
    await harness.close();
  });

  describe('widgets.get', () => {
    it('returns structuredContent matching the outputSchema on success — the caller comes from the token, not an argument [MCP-FR-0003, MCP-FR-0007]', async () => {
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:read',
      });
      const { client } = await connect_mcp_client(harness.fastify, { token });

      const result = await client.callTool({
        name: 'widgets.get',
        arguments: { id: WIDGET_A_ID },
      });

      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toEqual({
        id: WIDGET_A_ID,
        name: 'gizmo',
        createdAt: expect.any(String),
      });
      await client.close();
    });

    it('returns a safe isError for a missing widget, with no stack trace or internal detail', async () => {
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:read',
      });
      const { client } = await connect_mcp_client(harness.fastify, { token });

      const result = await client.callTool({
        name: 'widgets.get',
        arguments: { id: 'does-not-exist' },
      });

      expect(result.isError).toBe(true);
      const text = first_text(result);
      expect(text).not.toMatch(/at Object|node_modules|\.ts:\d+/);
      await client.close();
    });

    it('cannot read a widget owned by a different caller, with an error identical in SHAPE to "does not exist" [MCP-NFR-SEC-0008]', async () => {
      const token = await harness.mintToken({
        sub: 'user-b',
        scope: 'widgets:read',
      });
      const { client } = await connect_mcp_client(harness.fastify, { token });

      const otherOwnersWidget = await client.callTool({
        name: 'widgets.get',
        arguments: { id: WIDGET_A_ID },
      });
      const trulyMissing = await client.callTool({
        name: 'widgets.get',
        arguments: { id: WIDGET_B_ID }, // never seeded — genuinely absent
      });

      // Indistinguishable from "does not exist" — never leaks that user-a
      // owns a widget with this id. The message legitimately echoes back
      // the caller-SUPPLIED id (not a leak — the caller already knew it),
      // so compare with each message's own id substituted out; a message
      // that said anything MORE for "exists but not yours" (e.g. "owned by
      // another user") would fail this even after that substitution
      // (ADR-MCP-0010 MCP-NFR-SEC-0008).
      expect(otherOwnersWidget.isError).toBe(true);
      expect(trulyMissing.isError).toBe(true);
      const shape = (result: CallToolResult, id: string): string =>
        first_text(result).replace(id, '<id>');
      expect(shape(otherOwnersWidget, WIDGET_A_ID)).toBe(
        shape(trulyMissing, WIDGET_B_ID)
      );
      await client.close();
    });

    it('rejects an input validation failure before the handler runs', async () => {
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:read',
      });
      const { client } = await connect_mcp_client(harness.fastify, { token });

      const result = await client.callTool({
        name: 'widgets.get',
        arguments: { id: 'not-a-uuid' },
      });

      expect(result.isError).toBe(true);
      await client.close();
    });
  });

  describe('widgets.delete — destructive, MRTR-gated [MCP-FR-0004]', () => {
    it('the first call returns input_required and deletes nothing', async () => {
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:write',
      });
      const { client } = await connect_mcp_client(harness.fastify, {
        token,
        headers: {},
      });

      const value = (await client.request(
        {
          method: 'tools/call',
          params: { name: 'widgets.delete', arguments: { id: WIDGET_A_ID } },
        },
        { allowInputRequired: true }
      )) as CallToolResult | InputRequiredResult;

      expect(isInputRequiredResult(value)).toBe(true);
      await expect(
        harness.repository.find_by_id_for_owner(WIDGET_A_ID, 'user:user-a')
      ).resolves.not.toBeNull();
      await client.close();
    });

    it('auto-fulfils the confirmation and deletes the widget end to end', async () => {
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:write',
      });
      const { client } = await connect_mcp_client(harness.fastify, { token });
      client.setRequestHandler('elicitation/create', () =>
        Promise.resolve({
          action: 'accept',
          content: { confirm: true },
        })
      );

      const result = await client.callTool({
        name: 'widgets.delete',
        arguments: { id: WIDGET_A_ID },
      });

      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toEqual({
        deleted: true,
        id: WIDGET_A_ID,
      });
      await expect(
        harness.repository.find_by_id_for_owner(WIDGET_A_ID, 'user:user-a')
      ).resolves.toBeNull();
      await client.close();
    });

    it('rejects a tampered requestState and deletes nothing [MCP-NFR-SEC-0003]', async () => {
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

      const tampered = tamper_one_byte(first.requestState ?? '');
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
              requestState: tampered,
            },
          },
          { allowInputRequired: true }
        )
      ).rejects.toThrow();

      await expect(
        harness.repository.find_by_id_for_owner(WIDGET_A_ID, 'user:user-a')
      ).resolves.not.toBeNull();
      await client.close();

      // MCP-NFR-OBS-0002: one warn line with a fixed reason, never the
      // state itself, and nothing at error.
      const lines = harness.logLines().slice(since);
      const rejected = lines.filter(
        (l) => l['event'] === 'mcp.request_state_rejected'
      );
      expect(rejected).toHaveLength(1);
      expect(rejected[0]).toMatchObject({ level: 40, reason: 'mac' });
      expect(lines.some((l) => Number(l['level']) >= 50)).toBe(false);
      expect(JSON.stringify(lines)).not.toContain(tampered);
      expect(JSON.stringify(lines)).not.toContain(first.requestState ?? '');
    });

    it('rejects a requestState replayed by a different caller [MCP-NFR-SEC-0003]', async () => {
      const tokenA = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:write',
      });
      const tokenB = await harness.mintToken({
        sub: 'user-b',
        scope: 'widgets:write',
      });
      const { client: clientA } = await connect_mcp_client(harness.fastify, {
        token: tokenA,
      });
      const { client: clientB } = await connect_mcp_client(harness.fastify, {
        token: tokenB,
      });

      const first = (await clientA.request(
        {
          method: 'tools/call',
          params: { name: 'widgets.delete', arguments: { id: WIDGET_A_ID } },
        },
        { allowInputRequired: true }
      )) as unknown as InputRequiredResult;

      await expect(
        clientB.request(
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

      await expect(
        harness.repository.find_by_id_for_owner(WIDGET_A_ID, 'user:user-a')
      ).resolves.not.toBeNull();
      await clientA.close();
      await clientB.close();
    });

    it('rejects a confirmed retry whose arguments target a different widget than the requestState names', async () => {
      harness.repository.seed(WIDGET_B_ID, 'other', 'user:user-a');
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

      // Same (validly signed, correctly bound) requestState, but the retry's
      // OWN arguments now name a different widget.
      const retry = await client.request(
        {
          method: 'tools/call',
          params: {
            name: 'widgets.delete',
            arguments: { id: WIDGET_B_ID },
            inputResponses: {
              confirm: { action: 'accept', content: { confirm: true } },
            },
            requestState: first.requestState,
          },
        },
        { allowInputRequired: true }
      );

      expect(retry.isError).toBe(true);
      await expect(
        harness.repository.find_by_id_for_owner(WIDGET_A_ID, 'user:user-a')
      ).resolves.not.toBeNull();
      await expect(
        harness.repository.find_by_id_for_owner(WIDGET_B_ID, 'user:user-a')
      ).resolves.not.toBeNull();
      await client.close();
    });

    it('is scoped to the caller — cannot delete a widget owned by a different caller [MCP-NFR-SEC-0008]', async () => {
      const token = await harness.mintToken({
        sub: 'user-b',
        scope: 'widgets:write',
      });
      const { client } = await connect_mcp_client(harness.fastify, { token });
      client.setRequestHandler('elicitation/create', () =>
        Promise.resolve({
          action: 'accept',
          content: { confirm: true },
        })
      );

      const result = await client.callTool({
        name: 'widgets.delete',
        arguments: { id: WIDGET_A_ID },
      });

      expect(result.isError).toBe(true);
      await expect(
        harness.repository.find_by_id_for_owner(WIDGET_A_ID, 'user:user-a')
      ).resolves.not.toBeNull();
      await client.close();
    });
  });
});

function first_text(result: CallToolResult): string {
  const block = result.content[0];
  return block?.type === 'text' ? block.text : '';
}

function tamper_one_byte(value: string): string {
  if (value.length === 0) return 'x';
  const index = Math.floor(value.length / 2);
  const chars = value.split('');
  chars[index] = chars[index] === 'a' ? 'b' : 'a';
  return chars.join('');
}
