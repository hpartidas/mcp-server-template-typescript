import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

import { safe_log_name } from '@/common/observability/log-request-fields';
import {
  W3C_TRACE_ID_PATTERN,
  new_trace_id,
} from '@/common/observability/trace-context';

// W3C Trace Context: traceparent is version-traceid-parentid-flags, all
// lower-case hex. Version ff is invalid. Version 00 has exactly these four
// fields; a later version may append more, and is read by its first four.
const VERSION_PATTERN = /^[0-9a-f]{2}$/;
const PARENT_ID_PATTERN = /^(?!0{16})[0-9a-f]{16}$/;
const FLAGS_PATTERN = /^[0-9a-f]{2}$/;

/** The trace-id of a valid W3C `traceparent`, else `undefined`. */
export function parse_traceparent(value: string): string | undefined {
  const fields = value.split('-');
  const [version, traceId, parentId, flags] = fields;
  if (
    version === undefined ||
    traceId === undefined ||
    parentId === undefined ||
    flags === undefined
  ) {
    return undefined;
  }
  if (!VERSION_PATTERN.test(version) || version === 'ff') return undefined;
  if (version === '00' && fields.length !== 4) return undefined;
  if (
    !W3C_TRACE_ID_PATTERN.test(traceId) ||
    !PARENT_ID_PATTERN.test(parentId) ||
    !FLAGS_PATTERN.test(flags)
  ) {
    return undefined;
  }
  return traceId;
}

/** Thrown when a trace id that is not W3C-shaped reaches
 * {@link build_traceparent_header}. Every producer in this server emits the
 * W3C shape, so this means a bug, never caller input. */
export class InvalidTraceIdError extends Error {
  constructor() {
    super('trace id is not a W3C 32-hex trace id');
    this.name = 'InvalidTraceIdError';
  }
}

/**
 * ADR-MCP-0011 Amendment A1: every `trace_id` is a W3C trace id (32
 * lowercase hex, not all zero), so the same id travels upstream in
 * `traceparent` and one trace id spans every system a request touches.
 * The source, in order: the incoming `traceparent` header's trace-id when
 * valid; else an `x-request-id` that is itself a W3C trace id; else a new
 * random one. Any other value in either header is dropped, never returned
 * raw, so attacker-controlled text never reaches a log line.
 *
 * {@link resolve_trace_id} below is the ONLY caller: the request's one
 * trace id is resolved once, at the start of the request, and carried
 * through request-scoped context (trace-context.ts) from there.
 */
export function resolve_trace_id_core(
  get: (name: string) => string | undefined
): string {
  const traceparent = get('traceparent');
  const fromTraceparent =
    traceparent !== undefined ? parse_traceparent(traceparent) : undefined;
  if (fromTraceparent !== undefined) return fromTraceparent;
  const requestId = get('x-request-id');
  if (requestId !== undefined && W3C_TRACE_ID_PATTERN.test(requestId)) {
    return requestId;
  }
  return new_trace_id();
}

/** ADR-MCP-0011 Amendment A1, MCP-NFR-OBS-0005: the caller's
 * `x-request-id`, logged as `request_id`, when it is a safe logged name
 * (at most 128 printable ASCII characters, no spaces) and was not used as
 * the trace id; else `undefined`. */
export function resolve_request_id(
  req: IncomingMessage,
  traceId: string
): string | undefined {
  const value = safe_log_name(first_header(req.headers['x-request-id']));
  return value === traceId ? undefined : value;
}

// The trace id the /mcp hook resolved, per raw request, so the "request
// completed" line (written by pino-http after the request context is gone)
// carries the same id (app.module.ts trace_id_on_completion).
const recorded_ids = new WeakMap<IncomingMessage, string>();

/** Records `traceId` as the one trace id of `req`. */
export function record_trace_id(req: IncomingMessage, traceId: string): void {
  recorded_ids.set(req, traceId);
}

/** The trace id recorded for `req`, if the /mcp hook saw it. */
export function recorded_trace_id(req: IncomingMessage): string | undefined {
  return recorded_ids.get(req);
}

function first_header(
  value: string | string[] | undefined
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Same resolution as {@link resolve_trace_id_core}, reading a Node
 * `IncomingMessage`'s headers. Moved here (from `app.module.ts`, which
 * still re-exports it for its existing pino `genReqId` wiring and its own
 * tests) so `mcp.module.ts` can call it directly from its own onRequest
 * hook without importing `app.module.ts` — that import would be circular
 * (`app.module.ts` imports `McpModule` from `mcp.module.ts`).
 *
 * ADR-MCP-0011 Amendment A1: this is now the ONLY place a request's trace
 * id is resolved from headers. `mcp.module.ts`'s first onRequest hook calls
 * it once and carries the result through request-scoped context
 * (trace-context.ts) for the rest of the request — nothing downstream
 * (McpRequestLogger, the call logger, tool handlers) resolves it again.
 */
export function resolve_trace_id(req: IncomingMessage): string {
  return resolve_trace_id_core((name) => first_header(req.headers[name]));
}

/**
 * Builds a W3C `traceparent` header value carrying `traceId` (ADR-MCP-0011
 * Decision: "The upstream client sends traceparent with the same trace id
 * on every outbound call"). The parent-id (this call's own span) is a fresh
 * random 8 bytes each call; there is no real span tree here (ADR-MCP-0011
 * Non-Goals: no OpenTelemetry). Flags `01` (sampled).
 */
export function build_traceparent_header(traceId: string): string {
  if (!W3C_TRACE_ID_PATTERN.test(traceId)) throw new InvalidTraceIdError();
  const parentId = randomBytes(8).toString('hex');
  return `00-${traceId}-${parentId}-01`;
}
