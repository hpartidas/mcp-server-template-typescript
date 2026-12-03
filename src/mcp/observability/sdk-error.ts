import {
  MissingRequiredClientCapabilityError,
  UnsupportedProtocolVersionError,
} from '@modelcontextprotocol/server';
import type { PinoLogger } from 'nestjs-pino';

import { safe_log_name } from '@/common/observability/log-request-fields';
import {
  get_request_id,
  get_trace_id,
} from '@/common/observability/trace-context';

import { is_handled_app_fault } from './app-fault';

/**
 * ADR-MCP-0011 Amendment A1: the SDK's error hooks, `createMcpHandler`'s
 * `onerror` (the modern leg) and each McpServer's own `server.onerror` (the
 * legacy leg, where the transport reports).
 *
 * App faults never depend on these hooks: the app-callback guard
 * (app-fault.ts) logs a `failure` at `error` when the callback throws. A
 * report of such a fault, as the same object or rewrapped with the guard's
 * tag, is skipped here, so a fault is logged once.
 *
 * Every other error the SDK reports is logged once, at once, at `warn`
 * (MCP-NFR-OBS-0002): `mcp.client_rejection` when the class and prefix
 * lists below name a client-request rejection, else `mcp.sdk_error` with
 * reason `unrecognised`. That includes the SDK's own internal faults, which
 * therefore log at `warn`, not `error` (ADR-MCP-0011 Known Residual Risks).
 */
export function handle_sdk_error(pinoLogger: PinoLogger, err: Error): void {
  if (is_handled_app_fault(err)) return;
  const reason = client_rejection_reason(err);
  const event = reason === undefined ? SDK_ERROR_EVENT : REJECTION_EVENT;
  pinoLogger.warn(
    with_request_ids({ event, reason: reason ?? 'unrecognised' }),
    event
  );
}

const REJECTION_EVENT = 'mcp.client_rejection';
const SDK_ERROR_EVENT = 'mcp.sdk_error';

// These lists choose the event and the `reason` field only, never the
// level. By error class, where the SDK has one:
const CLIENT_REJECTION_CLASSES: readonly [
  errorClass: abstract new (...args: never[]) => Error,
  reason: string,
][] = [
  [UnsupportedProtocolVersionError, 'unsupported_protocol_version'],
  [MissingRequiredClientCapabilityError, 'missing_client_capability'],
];

// Otherwise by the fixed prefix of the SDK's own message, since the SDK
// builds these as plain `Error`s. test/mcp/call-logging.e2e.spec.ts
// triggers each one through the real SDK and checks the reason.
const CLIENT_REJECTION_PREFIXES: readonly [prefix: string, reason: string][] = [
  ['Rejected inbound request', 'rejected_inbound_request'],
  ['Unsupported Media Type', 'unsupported_media_type'],
  ['Not Acceptable', 'not_acceptable'],
  ['Invalid Request', 'invalid_request'],
  ['Bad Request', 'bad_request'],
];

// "Rejected inbound request (<cell>): ...": the cell is the SDK's own
// fixed id for the rule the request broke.
const REJECTION_CELL = /^Rejected inbound request \(([^)]*)\)/;

/** The fixed reason for a client-request rejection, or `undefined` when
 * neither list names `err`. Never the SDK message itself, which can quote
 * the request. */
export function client_rejection_reason(err: Error): string | undefined {
  for (const [errorClass, reason] of CLIENT_REJECTION_CLASSES) {
    if (err instanceof errorClass) return reason;
  }
  for (const [prefix, reason] of CLIENT_REJECTION_PREFIXES) {
    if (!err.message.startsWith(prefix)) continue;
    const cell = safe_log_name(REJECTION_CELL.exec(err.message)?.[1]);
    return cell ?? reason;
  }
  return undefined;
}

/** `fields` plus the current request's trace id and request id, when
 * inside a request. */
function with_request_ids(
  fields: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...fields };
  const traceId = get_trace_id();
  if (traceId !== undefined) out['trace_id'] = traceId;
  const requestId = get_request_id();
  if (requestId !== undefined) out['request_id'] = requestId;
  return out;
}

const REQUEST_STATE_EVENT = 'mcp.request_state_rejected';

// The SDK codec's own verification failures (createRequestStateCodec),
// thrown as plain `Error`s with these fixed messages.
const REQUEST_STATE_REASONS = new Set(['malformed', 'mac', 'expired', 'bind']);

/** The codec's reason when `err` is the codec rejecting a state, else
 * `undefined` (the verify hook itself failed). */
export function codec_rejection_reason(err: unknown): string | undefined {
  return err instanceof Error &&
    err.constructor === Error &&
    REQUEST_STATE_REASONS.has(err.message)
    ? err.message
    : undefined;
}

/**
 * ADR-MCP-0011 MCP-NFR-OBS-0002: a `requestState` that fails verification
 * (tampered, expired, replayed by another caller) is an expected rejection:
 * one `mcp.request_state_rejected` line at `warn` with the codec's fixed
 * reason, never the state itself. Logged by the app's verify hook when the
 * codec rejects (mcp-server.factory.ts).
 */
export function log_request_state_rejection(
  pinoLogger: PinoLogger,
  reason: string
): void {
  pinoLogger.warn(
    with_request_ids({ event: REQUEST_STATE_EVENT, reason }),
    REQUEST_STATE_EVENT
  );
}
