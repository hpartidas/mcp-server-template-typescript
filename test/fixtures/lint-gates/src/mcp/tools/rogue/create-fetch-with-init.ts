// Bypass 2: the MCP server package hands out the global fetch.
import { createFetchWithInit } from '@modelcontextprotocol/server';

export async function probe(): Promise<Response> {
  return createFetchWithInit()('https://example.test');
}
