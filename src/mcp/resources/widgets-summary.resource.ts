import { type ReadResourceResult } from '@modelcontextprotocol/server';

import { read_verified_caller } from '@/mcp/auth/verified-caller';
import type { WidgetsService } from '@/modules/widgets/widgets.service';
import type { ScopedRegistrar } from '@/mcp/scope-registration';

/**
 * The template's one example resource: a per-caller summary that differs by
 * who reads it (MCP-NFR-SEC-0002 — the SDK defaults uncustomized
 * `resources/read` results to `cacheScope: "private"`, which is exactly
 * right here and is left un-overridden on purpose).
 */
export function register_widgets_summary_resource(
  registrar: ScopedRegistrar,
  deps: { widgetsService: WidgetsService }
): void {
  // URI widgets://summary, from its RESOURCE_SCOPES entry.
  registrar.register_resource(
    'widgets-summary',
    {
      title: 'My widgets summary',
      description:
        "A summary of the caller's own widgets: how many exist. Differs per caller — never cache this across callers.",
      mimeType: 'application/json',
    },
    async (uri, ctx): Promise<ReadResourceResult> => {
      const caller = read_verified_caller(ctx.http?.authInfo);
      const count =
        caller === undefined
          ? 0
          : await deps.widgetsService.count_widgets(caller.owner_key);

      const body = JSON.stringify({
        count,
        generatedAt: new Date().toISOString(),
      });
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: body }],
      };
    }
  );
}
