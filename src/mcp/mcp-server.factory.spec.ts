import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { McpRequestContext } from '@modelcontextprotocol/server';

import { McpServerFactory } from './mcp-server.factory';
import { RequestStateProvider } from './request-state.provider';
import { AppFaultError } from '@/mcp/observability/app-fault';

const CTX = { era: 'modern' } as unknown as McpRequestContext;

function make_factory(): McpServerFactory {
  const widgetsService = {
    get_widget: jest.fn(),
    delete_widget: jest.fn(),
    count_widgets: jest.fn(),
  };
  const directoryClient = { lookup: jest.fn() };
  const requestState = new RequestStateProvider({
    config: {
      mcpRequestStateKey: 'a-request-state-hmac-key-at-least-32-bytes-long',
    },
  } as never);
  const pinoLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return new McpServerFactory(
    widgetsService as never,
    directoryClient as never,
    requestState,
    pinoLogger as never
  );
}

describe('McpServerFactory', () => {
  it('registers tools in a fixed order: widgets.get, widgets.delete, upstream.lookup [MCP-FR-0003]', async () => {
    const factory = make_factory();
    const server = factory.create(CTX);

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(clientTransport);

    const { tools } = await client.listTools();

    expect(tools.map((t) => t.name)).toEqual([
      'widgets.get',
      'widgets.delete',
      'upstream.lookup',
    ]);

    await client.close();
    await server.close();
  });

  it('registers the widgets://summary resource and the widgets.explain prompt', async () => {
    const factory = make_factory();
    const server = factory.create(CTX);

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(clientTransport);

    const { resources } = await client.listResources();
    const { prompts } = await client.listPrompts();

    expect(resources.map((r) => r.name)).toContain('widgets-summary');
    expect(prompts.map((p) => p.name)).toContain('widgets.explain');

    await client.close();
    await server.close();
  });

  it("routes the server's own error hook (the legacy leg) through the SDK error classifier: an SDK report once at warn, an already-logged app fault not again [MCP-NFR-OBS-0002, MCP-NFR-OBS-0004]", () => {
    const pinoLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const factory = new McpServerFactory(
      { get_widget: jest.fn() } as never,
      { lookup: jest.fn() } as never,
      new RequestStateProvider({
        config: {
          mcpRequestStateKey: 'a-request-state-hmac-key-at-least-32-bytes-long',
        },
      } as never),
      pinoLogger as never
    );
    const server = factory.create({} as never);

    // An SDK report is logged once, at once, at warn.
    server.server.onerror?.(
      new Error('Invalid Request: Batch must not exceed 100 messages')
    );
    expect(pinoLogger.warn).toHaveBeenCalledTimes(1);
    expect(pinoLogger.error).not.toHaveBeenCalled();

    // An app fault the guard already logged is not logged again.
    server.server.onerror?.(new AppFaultError());
    expect(pinoLogger.warn).toHaveBeenCalledTimes(1);
    expect(pinoLogger.error).not.toHaveBeenCalled();
  });

  it('builds a fresh server instance on every call (statelessness, ADR-MCP-0001)', () => {
    const factory = make_factory();

    const first = factory.create(CTX);
    const second = factory.create(CTX);

    expect(first).not.toBe(second);
  });
});
