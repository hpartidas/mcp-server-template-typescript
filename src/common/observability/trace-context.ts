import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

/** A W3C trace-context trace-id: 32 lowercase hex characters, not all
 * zero. Every trace id this server uses has this shape (ADR-MCP-0011
 * Amendment A1), so the same id can always travel upstream in
 * `traceparent`. */
export const W3C_TRACE_ID_PATTERN = /^(?!0{32})[0-9a-f]{32}$/;

/** A fresh random W3C trace id. `draw` is the random source, a seam for
 * the all-zero case. */
export function new_trace_id(
  draw: () => string = () => randomBytes(16).toString('hex')
): string {
  let id = draw();
  // All-zero is the W3C invalid value; at 2^-128 odds, draw again.
  while (!W3C_TRACE_ID_PATTERN.test(id)) id = draw();
  return id;
}

export interface PrincipalFields {
  actor_id: string;
  auth_id: string;
  actor_type: 'user' | 'machine';
}

/**
 * ADR-MCP-0011 Amendment A1: "The trace id is resolved once, when the
 * request arrives, and carried to every line produced while serving it,
 * through request-scoped context." This is that context.
 *
 * `mcp.module.ts`'s FIRST `onRequest` hook resolves the trace id exactly
 * once (the same resolution `McpRequestLogger` used to duplicate) and calls
 * {@link run_with_trace_context} around the rest of that request's
 * processing — every hook, the SDK handler, tool handlers, repository and
 * upstream calls all run as continuations of that one call, so Node's
 * AsyncLocalStorage carries the SAME store through the whole async chain.
 *
 * The store object is mutated in place (not replaced) so a later write —
 * `set_principal`, once `McpHttpGuard` verifies the caller — is visible to
 * everything that runs afterward in the same request, without threading an
 * updated value back through every layer.
 */
interface TraceContextStore {
  traceId: string;
  /** The caller's own `x-request-id`, when safe (trace-id.ts). */
  requestId?: string;
  principal?: PrincipalFields;
}

const storage = new AsyncLocalStorage<TraceContextStore>();

/** Runs `fn` (and everything it asynchronously triggers) with `traceId` as
 * the one trace id for the rest of this request, and `requestId`, when
 * given, as the caller's own request id. */
export function run_with_trace_context<T>(
  traceId: string,
  fn: () => T,
  requestId?: string
): T {
  return storage.run(
    requestId !== undefined ? { traceId, requestId } : { traceId },
    fn
  );
}

/** The caller's own request id for the current request, or `undefined`
 * when it sent none, sent an unsafe one, or outside any request. Logged as
 * `request_id` next to `trace_id` (ADR-MCP-0011 Amendment A1). */
export function get_request_id(): string | undefined {
  return storage.getStore()?.requestId;
}

/** The current request's trace id, or `undefined` outside any request
 * context (e.g. a call made outside `run_with_trace_context`, such as in a
 * script or at startup). Callers needing a value even then fall back to
 * {@link new_trace_id} (see call-logger.ts and upstream-http.client.ts). */
export function get_trace_id(): string | undefined {
  return storage.getStore()?.traceId;
}

/** Sets the caller's principal fields for the rest of this request, once
 * `McpHttpGuard` has verified the token (ADR-MCP-0011 Decision: "Principal
 * fields, set after ADR-MCP-0009 verification"). A no-op outside any
 * request context. */
export function set_principal(principal: PrincipalFields): void {
  const store = storage.getStore();
  if (store !== undefined) store.principal = principal;
}

/** The current request's principal fields, or `undefined` before
 * verification, on a machine caller with no identity, or outside any
 * request context. */
export function get_principal(): PrincipalFields | undefined {
  return storage.getStore()?.principal;
}
