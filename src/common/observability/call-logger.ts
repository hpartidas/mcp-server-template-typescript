import { randomUUID } from 'node:crypto';

import type { PinoLogger } from 'nestjs-pino';

import {
  get_principal,
  get_request_id,
  get_trace_id,
  new_trace_id,
} from './trace-context';

const START_EVENT = 'call.start';
const END_EVENT = 'call.end';

/** ADR-MCP-0011 Amendment A1: the fixed outcome vocabulary for a call to
 * another system. */
export type CallOutcome =
  'ok' | 'error' | 'timeout' | 'rate_limited' | 'invalid_response';

export interface CallLoggerDeps {
  pinoLogger: PinoLogger;
}

export interface CallDescriptor {
  /** `upstream-api`, `db`, or the name of any other upstream client. */
  target: string;
  /** The HTTP method and path template (`GET /v1/items`), never the
   * filled-in path or query values; for the database, the repository
   * method (`widgets.find_by_id_for_owner`), never SQL or parameters. */
  operation: string;
  /** 1 for the first attempt; a retry is a new pair with `attempt`
   * increased by one. Defaults to 1. */
  attempt?: number;
  /** False when a retry may follow. Defaults to true. A `rate_limited`
   * outcome logs at `warn` while a retry may follow, and at `error` on the
   * final attempt, where it is a failure after retries. */
  finalAttempt?: boolean;
}

export interface CallOutcomeReport {
  outcome: CallOutcome;
  /** The HTTP status, when there is one. */
  status?: number;
  /** Names the failure class without detail from the other system. */
  errorCategory?: string;
}

/** Passed to the wrapped call so it can report a precise outcome before it
 * returns or throws. When `fn` throws without calling `report`, the outcome
 * defaults to `error` with `errorCategory: "unexpected"`. */
export type ReportOutcome = (result: CallOutcomeReport) => void;

/** ADR-MCP-0011 Amendment A1: the level of `call.start`, the same in every
 * environment. A call that crosses to another system is logged at `info`
 * by default, so every boundary shows what goes out and what comes back
 * without anyone enabling `debug` first. `debug` is for steps inside the
 * service. Changing the decision is this one line. */
export const CALL_START_LEVEL: 'info' | 'debug' = 'info';

/** The `errorCategory` an upstream client reports for a `401` it answers by
 * re-authenticating and trying again. ADR-MCP-0011 Amendment A1, Levels:
 * that call.end is an expected rejection, at `warn`. */
export const REAUTHENTICATE_ERROR_CATEGORY = 'reauthenticate';

function end_level(
  outcome: CallOutcome,
  finalAttempt: boolean,
  errorCategory: string | undefined
): 'info' | 'warn' | 'error' {
  // ADR-MCP-0011 Amendment A1: "call.end at info for ok, warn for an expected
  // rejection (429, a 401 that triggers re-authentication), and error for a
  // failure after retries, a timeout, an invalid response or a database
  // error." A 429 is an expected rejection while a retry may follow; on the
  // final attempt it is a failure after retries. An upstream client that
  // answers a 401 by re-authenticating reports REAUTHENTICATE_ERROR_CATEGORY.
  if (outcome === 'ok') return 'info';
  if (outcome === 'rate_limited' && !finalAttempt) return 'warn';
  if (outcome === 'error' && errorCategory === REAUTHENTICATE_ERROR_CATEGORY) {
    return 'warn';
  }
  return 'error';
}

/** `{ request_id }` when the caller sent a safe `x-request-id`, else `{}`. */
function request_id_field(): Record<string, string> {
  const requestId = get_request_id();
  return requestId !== undefined ? { request_id: requestId } : {};
}

function log(
  deps: CallLoggerDeps,
  level: 'debug' | 'info' | 'warn' | 'error',
  fields: Record<string, unknown>,
  event: string
): void {
  // ADR-MCP-0011 Amendment A1: the line carries `event`; the event name is
  // also the line's `message`.
  deps.pinoLogger[level]({ event, ...fields }, event);
}

/**
 * Wraps one call to another system end to end (ADR-MCP-0011 Amendment A1,
 * MCP-NFR-OBS-0003): logs `call.start` before invoking `fn`, and `call.end`
 * after, in a `finally`, so the end line is emitted even when `fn` throws.
 *
 * `fn` receives a {@link ReportOutcome} callback to set a precise outcome
 * (status/errorCategory) before it returns or throws — the original thrown
 * error is always rethrown unchanged (never wrapped), so callers upstream of
 * this helper see the exact same exception they would without it.
 *
 * `call_id` is a fresh random id per call (per attempt — a retry is a new
 * pair, per {@link CallDescriptor.attempt}). `trace_id` and the principal
 * fields come from the request-scoped context (trace-context.ts) — never
 * threaded through as parameters, so every call within one request
 * automatically carries the SAME trace id as that request's `mcp.request`
 * line (MCP-NFR-OBS-0004).
 */
export async function with_call_logging<T>(
  deps: CallLoggerDeps,
  descriptor: CallDescriptor,
  fn: (report: ReportOutcome) => Promise<T>
): Promise<T> {
  const callId = randomUUID();
  // Outside any request context (e.g. a script), fall back to a fresh id
  // rather than omitting trace_id — every call.start/call.end line still
  // needs a value, just not one correlated to a request that does not exist.
  const traceId = get_trace_id() ?? new_trace_id();
  const principal = get_principal();
  const attempt = descriptor.attempt ?? 1;

  const baseFields: Record<string, unknown> = {
    target: descriptor.target,
    operation: descriptor.operation,
    call_id: callId,
    attempt,
    trace_id: traceId,
    ...request_id_field(),
    ...(principal ?? {}),
  };

  log(deps, CALL_START_LEVEL, baseFields, START_EVENT);
  const startedAt = process.hrtime.bigint();

  let report: CallOutcomeReport = { outcome: 'ok' };
  const setReport: ReportOutcome = (result) => {
    report = result;
  };

  try {
    return await fn(setReport);
  } catch (err) {
    if (report.outcome === 'ok') {
      report = { outcome: 'error', errorCategory: 'unexpected' };
    }
    throw err;
  } finally {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const endFields: Record<string, unknown> = {
      ...baseFields,
      outcome: report.outcome,
      duration_ms: Math.round(durationMs),
    };
    if (report.status !== undefined) endFields['status'] = report.status;
    if (report.errorCategory !== undefined) {
      endFields['error_category'] = report.errorCategory;
    }
    log(
      deps,
      end_level(
        report.outcome,
        descriptor.finalAttempt ?? true,
        report.errorCategory
      ),
      endFields,
      END_EVENT
    );
  }
}

/**
 * Specialization of {@link with_call_logging} for a database call
 * (`target: "db"`, always a single attempt): success reports `ok`, any
 * thrown error reports `error` with `errorCategory: "database_error"` and
 * is rethrown unchanged. Used by `base.repository.ts` so every repository
 * method call is logged the same way without repeating this shape.
 */
export async function with_db_call_logging<T>(
  deps: CallLoggerDeps,
  operation: string,
  fn: () => Promise<T>
): Promise<T> {
  return with_call_logging(
    deps,
    { target: 'db', operation },
    async (report) => {
      try {
        const value = await fn();
        report({ outcome: 'ok' });
        return value;
      } catch (err) {
        report({ outcome: 'error', errorCategory: 'database_error' });
        throw err;
      }
    }
  );
}
