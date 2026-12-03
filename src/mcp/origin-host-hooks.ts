import {
  hostHeaderValidation,
  originValidation,
} from '@modelcontextprotocol/fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';

import type { Config } from '@/config/config.schema';

/**
 * DNS-rebinding protection for /mcp (ADR-MCP-0001 MCP-NFR-SEC-0001): the SDK's
 * own Fastify `onRequest` hooks, scoped to the /mcp route only (never the
 * whole app — health probes must not be rejected by an internal Host
 * header that isn't in the caller-facing allowlist). Allowed values come
 * from config; config validation already refuses a wildcard.
 */
export function build_origin_host_hooks(
  config: Config
): Array<(request: FastifyRequest, reply: FastifyReply) => Promise<void>> {
  return [
    hostHeaderValidation(config.mcpAllowedHosts),
    originValidation(config.mcpAllowedOrigins),
  ];
}
