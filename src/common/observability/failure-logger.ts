import type { PinoLogger } from 'nestjs-pino';

import { get_principal, get_request_id, get_trace_id } from './trace-context';

const EVENT = 'failure';

/**
 * ADR-MCP-0011 Amendment A1, MCP-NFR-OBS-0004: logs exactly one `failure`
 * line at `error` for an unexpected exception — the global exception
 * filter, the MCP tool error path, or any catch that converts an unexpected
 * error into an `isError` result. `message` is the caller's OWN safe
 * message (never the exception's own message or stack — those can carry
 * user input or internal detail); `error_class` is the exception's
 * constructor name, for grouping without exposing detail.
 *
 * `trace_id` and the principal fields come from the request-scoped context
 * (trace-context.ts), so a failure line always correlates with the same
 * `mcp.request` line as every other line produced while serving that
 * request — never a second, independent resolution.
 */
export function log_failure(
  pinoLogger: PinoLogger,
  err: unknown,
  message: string
): void {
  // `message` is written through pino's message argument, which the
  // logger config maps to the `message` field (app.module.ts messageKey).
  const fields: Record<string, unknown> = {
    event: EVENT,
    error_class: error_class_name(err),
  };
  const traceId = get_trace_id();
  if (traceId !== undefined) fields['trace_id'] = traceId;
  const requestId = get_request_id();
  if (requestId !== undefined) fields['request_id'] = requestId;
  const principal = get_principal();
  if (principal !== undefined) Object.assign(fields, principal);

  pinoLogger.error(fields, message);
}

function error_class_name(err: unknown): string {
  return err instanceof Error ? err.constructor.name : 'UnknownError';
}
