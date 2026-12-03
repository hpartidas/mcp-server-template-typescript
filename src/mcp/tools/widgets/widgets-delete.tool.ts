import {
  acceptedContent,
  inputRequired,
  type CallToolResult,
  type InputRequiredResult,
} from '@modelcontextprotocol/server';
import type { PinoLogger } from 'nestjs-pino';
import { z } from 'zod';

import { NotFoundError } from '@/common/exceptions';
import { log_failure } from '@/common/observability/failure-logger';
import { read_verified_caller } from '@/mcp/auth/verified-caller';
import { WidgetIdInputSchema } from '@/modules/widgets/widgets.model';
import type { WidgetsService } from '@/modules/widgets/widgets.service';

import type {
  RequestStateProvider,
  WidgetDeleteRequestState,
} from '../../request-state.provider';
import type { ScopedRegistrar } from '@/mcp/scope-registration';

const ConfirmationSchema = z.object({
  confirm: z.boolean().meta({ title: 'Confirm deletion' }),
});

const DeleteOutputSchema = z.object({
  deleted: z.literal(true),
  id: z.uuid(),
});

/**
 * `widgets.delete` — destructive (MCP Rules § Tools: `destructiveHint`), so
 * the first call never deletes data. It returns `input_required` and only
 * acts once the caller confirms through MRTR (ADR-MCP-0001 MCP-FR-0004).
 *
 * The minted `requestState` carries the widget id being confirmed
 * (MCP-NFR-SEC-0003): on the confirming retry, the id in the (now-verified,
 * caller-bound) `requestState` must match the id in the retry's own
 * arguments — a client that echoes the original signed state but edits the
 * tool argument to target a different widget is rejected as a business
 * failure, never a silent redirect.
 */
export function register_widgets_delete_tool(
  registrar: ScopedRegistrar,
  deps: {
    widgetsService: WidgetsService;
    requestState: RequestStateProvider;
    pinoLogger: PinoLogger;
  }
): void {
  registrar.register_tool(
    'widgets.delete',
    {
      title: 'Delete widget',
      description:
        'Delete one widget owned by the caller, after the caller confirms. Destructive and irreversible — the first call never deletes anything; it asks for confirmation. Retry the same call with the confirmation to perform the delete.',
      inputSchema: WidgetIdInputSchema,
      outputSchema: DeleteOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    async ({ id }, ctx): Promise<CallToolResult | InputRequiredResult> => {
      // ADR-MCP-0010 A1: data is scoped to the verified caller's owner key
      // (`<principal_kind>:<subject>`), so a user and a client with the same
      // subject string never see each other's rows.
      const caller = read_verified_caller(ctx.http?.authInfo);
      if (caller === undefined) {
        return {
          content: [{ type: 'text', text: 'Authentication required' }],
          isError: true,
        };
      }

      const confirmed = acceptedContent(
        ctx.mcpReq.inputResponses,
        'confirm',
        ConfirmationSchema
      );

      if (confirmed?.confirm !== true) {
        return inputRequired({
          inputRequests: {
            confirm: inputRequired.elicit({
              message: `Delete widget "${id}"? This cannot be undone.`,
              requestedSchema: ConfirmationSchema,
            }),
          },
          requestState: await deps.requestState.codec.mint(
            { widgetId: id },
            ctx
          ),
        });
      }

      const state = ctx.mcpReq.requestState<WidgetDeleteRequestState>();
      if (state?.widgetId !== id) {
        // The signed requestState verified fine (caller + method bound), but
        // does not name the widget this retry's arguments target — reject
        // rather than delete the wrong resource.
        return {
          content: [
            {
              type: 'text',
              text: 'The confirmation does not match this widget. Please try again.',
            },
          ],
          isError: true,
        };
      }

      try {
        await deps.widgetsService.delete_widget(id, caller.owner_key);
        return {
          content: [{ type: 'text', text: `Deleted widget "${id}"` }],
          structuredContent: { deleted: true, id },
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
        log_failure(deps.pinoLogger, err, 'widgets.delete failed unexpectedly');
        return {
          content: [{ type: 'text', text: 'Could not delete the widget' }],
          isError: true,
        };
      }
    }
  );
}
