import {
  McpServer,
  type McpRequestContext,
} from '@modelcontextprotocol/server';

import { SERVER_NAME, SERVER_VERSION } from '../mcp-server.factory';

/**
 * ADR-MCP-0010 A1 MCP-NFR-SEC-0018 and ADR-MCP-0001 A2: the server that
 * answers requests the dispatch check finds unlisted (a tool, resource URI,
 * prompt or completion reference with no scope entry, or a method outside
 * the allow-lists).
 *
 * It holds nothing: one tool, one resource and one prompt are registered
 * only to switch on the SDK's own handlers for those methods and are then
 * removed, so every lookup misses. The SDK therefore produces its own
 * answer for the request (the same code, message, HTTP status, framing and
 * header checks as for an unknown item on the application server), and no
 * handler the application server registered, however it registered it, is
 * reachable. Built here, not by McpServerFactory, so nothing that changes
 * the application factory changes this server.
 *
 * This file and scope-registration.ts are the only places raw SDK
 * registration is allowed (eslint.config.mjs).
 */
/** The callback given to each placeholder before it is removed. It never
 * runs: the placeholders are gone before the server serves anything. */
export function unlisted_placeholder(): never {
  throw new UnlistedPlaceholderCalledError();
}

/** Thrown only if a removed placeholder were ever called. */
export class UnlistedPlaceholderCalledError extends Error {
  constructor() {
    super('the unlisted server has no handlers');
    this.name = 'UnlistedPlaceholderCalledError';
  }
}

export function build_unlisted_server(_ctx: McpRequestContext): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  server.registerTool('unlisted', {}, unlisted_placeholder).remove();
  server
    .registerResource(
      'unlisted',
      'unlisted://unlisted',
      {},
      unlisted_placeholder
    )
    .remove();
  server.registerPrompt('unlisted', {}, unlisted_placeholder).remove();
  return server;
}
