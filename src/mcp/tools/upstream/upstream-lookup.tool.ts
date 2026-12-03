import { Logger } from '@nestjs/common';
import { type CallToolResult } from '@modelcontextprotocol/server';
import type { PinoLogger } from 'nestjs-pino';
import { z } from 'zod';

import { log_failure } from '@/common/observability/failure-logger';
import { read_verified_caller } from '@/mcp/auth/verified-caller';
import { UpstreamError } from '@/upstream/example-directory/example-directory.client';
import type { ExampleDirectoryClient } from '@/upstream/example-directory/example-directory.client';
import { DirectoryItemSchema } from '@/upstream/example-directory/example-directory.model';
import type { ScopedRegistrar } from '@/mcp/scope-registration';

const logger = new Logger('upstream.lookup');

const InputSchema = z.object({
  query: z.string().min(1).max(200),
});

const OutputSchema = z.object({
  item: DirectoryItemSchema.nullable(),
});

/**
 * `upstream.lookup` — calls the example directory upstream through
 * {@link ExampleDirectoryClient} (MCP Rules § Upstream APIs). The client
 * uses its own credential (`UPSTREAM_API_KEY`); the caller's MCP bearer
 * token is never read here and never forwarded. The caller travels
 * upstream as the `VerifiedCaller` from the auth context (ADR-MCP-0010
 * A1 MCP-FR-0011), never from an argument. Upstream failures are mapped to
 * a safe `isError` message — never the upstream's status body.
 *
 * The trace id the client sends upstream (and logs on every
 * `call.start`/`call.end` line) comes from request-scoped context
 * (trace-context.ts) — this handler does not resolve or pass one.
 */
export function register_upstream_lookup_tool(
  registrar: ScopedRegistrar,
  deps: { directoryClient: ExampleDirectoryClient; pinoLogger: PinoLogger }
): void {
  registrar.register_tool(
    'upstream.lookup',
    {
      title: 'Look up in the example directory',
      description:
        "Look up an item in the example directory upstream service by a free-text query. Read-only. Calls an external API with the server's own credentials, never the caller's token. Returns a safe error if the upstream is unavailable.",
      inputSchema: InputSchema,
      outputSchema: OutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ query }, ctx): Promise<CallToolResult> => {
      const caller = read_verified_caller(ctx.http?.authInfo);
      if (caller === undefined) {
        // Defense in depth — the Fastify preHandler already requires a
        // verified token before this handler can be reached.
        return {
          content: [{ type: 'text', text: 'Authentication required' }],
          isError: true,
        };
      }

      try {
        const item = await deps.directoryClient.lookup(caller, query);
        return {
          content: [
            {
              type: 'text',
              text: item === null ? 'No match found' : JSON.stringify(item),
            },
          ],
          structuredContent: { item },
        };
      } catch (err) {
        if (err instanceof UpstreamError) {
          // An anticipated, already-classified upstream failure — the
          // client's own call.start/call.end line already recorded it
          // (ADR-MCP-0011 Amendment A1). Not an "unexpected exception"
          // (MCP-NFR-OBS-0004), so no failure event here.
          logger.warn(`upstream.lookup failed: ${err.message}`);
        } else {
          log_failure(
            deps.pinoLogger,
            err,
            'upstream.lookup failed unexpectedly'
          );
        }
        return {
          content: [
            {
              type: 'text',
              text: 'The upstream directory service is unavailable. Try again later.',
            },
          ],
          isError: true,
        };
      }
    }
  );
}
