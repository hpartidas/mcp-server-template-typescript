import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import type { FastifyInstance } from 'fastify';

import { build_inject_fetch } from './inject-fetch';
import { TEST_RESOURCE_URL } from './mcp-test-app';

export interface ConnectOptions {
  token?: string;
  headers?: Record<string, string>;
}

export interface ConnectedClient {
  client: Client;
  transport: StreamableHTTPClientTransport;
}

/** Connects the real MCP `Client` over `StreamableHTTPClientTransport`,
 * routed through Fastify's `.inject()` (see inject-fetch.ts) — no socket,
 * no mocked SDK, the real protocol path end to end. */
export async function connect_mcp_client(
  fastify: FastifyInstance,
  opts: ConnectOptions = {}
): Promise<ConnectedClient> {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token !== undefined) {
    headers['Authorization'] = `Bearer ${opts.token}`;
  }

  const transport = new StreamableHTTPClientTransport(
    new URL(TEST_RESOURCE_URL),
    {
      fetch: build_inject_fetch(fastify),
      requestInit: { headers },
    }
  );

  const client = new Client(
    { name: 'test-harness', version: '1.0.0' },
    {
      versionNegotiation: { mode: 'auto' },
      // widgets.delete's MRTR confirmation is an elicitation — declare the
      // capability so auto-fulfilment (or a manually-registered handler)
      // can answer it. Harmless for tools that never elicit.
      capabilities: { elicitation: { form: {} } },
    }
  );
  await client.connect(transport);
  return { client, transport };
}
