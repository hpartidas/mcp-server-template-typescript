import type { CallToolResult } from '@modelcontextprotocol/server';
import type { PinoLogger } from 'nestjs-pino';

import { NotFoundError } from '@/common/exceptions';
import { log_failure } from '@/common/observability/failure-logger';
import { read_verified_caller } from '@/mcp/auth/verified-caller';
import type { WidgetsService } from '@/modules/widgets/widgets.service';
import {
  WidgetIdInputSchema,
  WidgetSchema,
} from '@/modules/widgets/widgets.model';
import type { ScopedRegistrar } from '@/mcp/scope-registration';

/**
 * `widgets.get` — read one widget owned by the caller (MCP Rules § Tools).
 * Read-only: `readOnlyHint: true`. Scoped at the repository query to the
 * verified caller's `owner_key`, read with `read_verified_caller` from
 * `ctx.http.authInfo`, never from a tool argument.
 */
export function register_widgets_get_tool(
  registrar: ScopedRegistrar,
  deps: { widgetsService: WidgetsService; pinoLogger: PinoLogger }
): void {
  registrar.register_tool(
    'widgets.get',
    {
      title: 'Get widget',
      description:
        "Read one widget owned by the caller, by its id. Read-only — never modifies data. Returns a safe error when the widget does not exist or is not owned by the caller (the two cases are indistinguishable to avoid leaking existence of another caller's data).",
      inputSchema: WidgetIdInputSchema,
      outputSchema: WidgetSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ id }, ctx): Promise<CallToolResult> => {
      // ADR-MCP-0010 A1: data is scoped to the verified caller's owner key
      // (`<principal_kind>:<subject>`), so a user and a client with the same
      // subject string never see each other's rows.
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
        const widget = await deps.widgetsService.get_widget(
          id,
          caller.owner_key
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(widget) }],
          structuredContent: widget,
        };
      } catch (err) {
        if (err instanceof NotFoundError) {
          return {
            content: [
              { type: 'text', text: `No widget found with id "${id}"` },
            ],
            isError: true,
          };
        }
        log_failure(deps.pinoLogger, err, 'widgets.get failed unexpectedly');
        return {
          content: [{ type: 'text', text: 'Could not read the widget' }],
          isError: true,
        };
      }
    }
  );
}
