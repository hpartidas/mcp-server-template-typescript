import {
  isInputRequiredResult,
  type CallToolResult,
  type InputRequiredResult,
  type McpServer,
  type ServerContext,
} from '@modelcontextprotocol/server';
import type { PinoLogger } from 'nestjs-pino';

import { AppError } from '@/common/exceptions';

import { log_failure } from './failure-logger';

/** A tool returned `structuredContent` that fails its own `outputSchema`.
 * Named so the failure line's `error_class` groups these faults. Carries no
 * detail from the output itself. */
export class ToolOutputSchemaError extends Error {
  constructor() {
    super('tool output failed its own output schema');
    this.name = 'ToolOutputSchemaError';
  }
}

const GENERIC_FAILURE_MESSAGE =
  'The tool failed unexpectedly. Try again later.';

type ToolResult = CallToolResult | InputRequiredResult;
type ToolCallback = (args: unknown, ctx: ServerContext) => Promise<ToolResult>;

/** The one method this wrapper needs off a tool's `outputSchema` — every
 * schema this template registers is a Zod object (`z.object({...})`), which
 * satisfies this structurally without importing `zod` here. */
interface ToolOutputSchema {
  safeParseAsync: (data: unknown) => Promise<{ success: boolean }>;
}

interface ToolConfigWithOutputSchema {
  outputSchema?: ToolOutputSchema;
}

/** Mirrors the SDK's own `validateToolOutput` gate (`mcp-DYuW2ZSs.mjs`):
 * an `InputRequiredResult` or an `isError` result is never checked against
 * the output schema — only a genuine successful result is. */
function needs_output_validation(result: ToolResult): result is CallToolResult {
  return !isInputRequiredResult(result) && result.isError !== true;
}

/**
 * Installs a safety net around every tool this {@link McpServer} instance
 * registers from this point on, by wrapping `server.registerTool` itself
 * (MCP Rules § Tools, ADR-MCP-0011 MCP-NFR-OBS-0004).
 *
 * `@modelcontextprotocol/server` 2.x's `setToolRequestHandlers` wraps
 * `validateToolInput`, the registered callback and `validateToolOutput` in
 * ONE try/catch and, for anything except its own `UrlElicitationRequired`
 * protocol error, returns `createToolError(error.message)` — the raw
 * `.message` of WHATEVER was thrown, sent straight to the model. A tool
 * handler that lets an unexpected exception escape (a bug, a call outside
 * its own try/catch, an upstream/database failure it did not anticipate)
 * would otherwise leak that raw message, violating "Never return stack
 * traces, SQL, upstream bodies or internal ids" (MCP Rules § Tools).
 *
 * A thrown {@link AppError} (this template's domain-error base class,
 * `src/common/exceptions`) is treated as KNOWN and SAFE, its `.message` is
 * already written for the model, so it is rethrown unchanged: the SDK's own
 * `createToolError(error.message)` then produces the exact same result as
 * it would have without this wrapper. Anything else is logged once as a
 * `failure` event (MCP-NFR-OBS-0004) and mapped to one generic `isError`
 * result that names no internal detail.
 *
 * Every tool in this template already catches its OWN known errors
 * internally (see widgets-get.tool.ts, widgets-delete.tool.ts,
 * upstream-lookup.tool.ts) and never lets them reach this catch; this
 * wrapper is the backstop for whatever a tool's own try/catch does not
 * cover, and it keeps a FUTURE tool safe even if it only throws an
 * `AppError` and skips writing its own catch.
 *
 * Review round 1 fix (2026-09-30, ADR-MCP-0011 MCP-NFR-OBS-0004): this
 * wrapper ALSO validates a successful result's `structuredContent` against
 * the tool's own `outputSchema` before returning it, exactly the same check
 * the SDK's OWN `validateToolOutput` performs. Doing it HERE — inside this
 * wrapper's own try/catch, before returning to the SDK — means the SDK's
 * later `validateToolOutput` call never sees an invalid output: it always
 * finds either a schema-valid result or one this wrapper already turned
 * into a generic `isError` result. Previously that later SDK-owned check
 * ran outside this wrapper entirely, so a schema mismatch (a real bug, not
 * caller error) skipped the `failure` event and returned the SDK's raw,
 * unredacted validation message straight to the caller.
 *
 * Installed ONCE, centrally, in `mcp-server.factory.ts`, never per tool
 * (`register_*_tool` functions are unchanged and know nothing about this).
 */
export function install_tool_error_wrapper(
  server: McpServer,
  pinoLogger: PinoLogger
): void {
  // A narrow, documented cast at exactly this boundary: registerTool's real
  // type is a generic overload (input/output schema shape), which no
  // wrapper this general can express structurally. Everything inside this
  // function is fully typed against ToolCallback/ToolResult.
  const original = server.registerTool.bind(server) as (
    name: string,
    config: unknown,
    callback: ToolCallback
  ) => unknown;

  server.registerTool = ((
    name: string,
    config: unknown,
    callback: ToolCallback
  ): unknown => {
    const outputSchema = (config as ToolConfigWithOutputSchema).outputSchema;

    const wrapped: ToolCallback = async (args, ctx) => {
      try {
        const result = await callback(args, ctx);

        if (outputSchema !== undefined && needs_output_validation(result)) {
          const valid =
            result.structuredContent !== undefined &&
            (await outputSchema.safeParseAsync(result.structuredContent))
              .success;
          if (!valid) {
            // Never log the Zod issue text itself — some issue codes
            // interpolate the received value, which could be the marker a
            // caller-shaped bug placed in the bad field. A fixed, safe
            // message is all `log_failure` ever gets.
            log_failure(
              pinoLogger,
              new ToolOutputSchemaError(),
              `${name} produced output that failed its own output schema`
            );
            return {
              content: [{ type: 'text', text: GENERIC_FAILURE_MESSAGE }],
              isError: true,
            };
          }
        }

        return result;
      } catch (err) {
        if (err instanceof AppError) throw err;
        log_failure(pinoLogger, err, `${name} failed unexpectedly`);
        return {
          content: [{ type: 'text', text: GENERIC_FAILURE_MESSAGE }],
          isError: true,
        };
      }
    };
    return original(name, config, wrapped);
  }) as typeof server.registerTool;
}
