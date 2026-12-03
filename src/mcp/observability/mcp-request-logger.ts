import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ServerResponse } from 'node:http';

import { resolve_log_level } from '@/app.module';

import type { AuthInfoWithActor } from '../auth/jwks-token.verifier';

import { classify_mcp_response } from './mcp-request-outcome';
import { safe_log_name } from '@/common/observability/log-request-fields';
import { get_request_id } from '@/common/observability/trace-context';

const EVENT = 'mcp.request';

function first_header(
  value: string | string[] | undefined
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

// The SDK writes Web Streams internally, so chunks reaching Node's raw
// response arrive as `Uint8Array`, not always a Node `Buffer` — a plain
// Uint8Array fails `Buffer.isBuffer()` (it checks the Buffer subclass, not
// the more general typed-array shape every Buffer also satisfies), which
// silently dropped every SDK-written chunk before this used `instanceof`.
function collect_chunk(chunk: unknown, into: Buffer[]): void {
  if (typeof chunk === 'string') {
    into.push(Buffer.from(chunk));
  } else if (chunk instanceof Uint8Array) {
    into.push(Buffer.from(chunk));
  }
}

/** `to_node_request` in mcp.module.ts sets `auth` directly on the raw Node
 * request it hands the SDK — this is the same object as `request.raw`, so
 * it is readable back here once the guard/SDK have run. */
interface RawRequestWithAuth {
  auth?: Partial<AuthInfoWithActor>;
}

/**
 * Emits exactly one `mcp.request` summary log line per request to /mcp
 * (ADR-MCP-0011 MCP-NFR-OBS-0001). {@link attach} MUST be called as the
 * FIRST route-level `onRequest` hook (see mcp.module.ts) — before
 * Origin/Host validation and the auth guard — so it captures the outcome no
 * matter which layer terminates the request: an Origin/Host 403, a guard
 * 401/403/429, or the SDK handler's own success/failure response.
 *
 * The /mcp route writes its response directly to `reply.raw`, bypassing
 * Fastify's own `reply.send()` pipeline for the SDK path (see
 * `handle_mcp_request`) — a Fastify `onSend` hook never fires for that path,
 * and `reply.statusCode` is never populated by it either. This patches the
 * raw Node response's `write`/`end` to capture the bytes actually written,
 * and reads `res.statusCode` once `finish` fires — the only points that
 * are reliable for a response written this way (see
 * `classify_mcp_response`'s doc for the body-shape reasoning).
 *
 * Never logs tool arguments, results, `inputResponses` or `requestState`
 * (MCP-NFR-SEC-0010) — only the summary fields below, which is why this
 * reads the response BYTES for classification but never passes them to the
 * logger itself.
 */
@Injectable()
export class McpRequestLogger {
  constructor(private readonly logger: PinoLogger) {}

  /**
   * `traceId` (ADR-MCP-0011 Amendment A1) is resolved exactly once, by
   * `mcp.module.ts`'s first onRequest hook, BEFORE `attach` runs — passed
   * in here rather than resolved again, so this line's `trace_id` is
   * guaranteed to be the SAME value every other line of this request
   * carries (see trace-context.ts). This used to call `resolve_trace_id`
   * itself, which was the second, independent resolution the review notes
   * in ADR-MCP-0011 describe.
   */
  attach(request: FastifyRequest, reply: FastifyReply, traceId: string): void {
    const start = process.hrtime.bigint();
    // Read now, inside the request context; the finish event may fire
    // outside it.
    const requestId = get_request_id();
    // Caller headers, bounded like any logged name (log-request-fields.ts):
    // an unsafe Mcp-Method logs as `invalid`, an unsafe Mcp-Name not at all.
    const rawMethod = first_header(request.headers['mcp-method']);
    const mcpMethod =
      rawMethod === undefined
        ? request.method === 'POST'
          ? 'unknown'
          : request.method
        : (safe_log_name(rawMethod) ?? 'invalid');
    const mcpName = safe_log_name(first_header(request.headers['mcp-name']));

    const res = reply.raw;
    const chunks: Buffer[] = [];
    const original_write = res.write.bind(res);
    const original_end = res.end.bind(res);

    res.write = ((chunk: unknown, ...rest: unknown[]): boolean => {
      collect_chunk(chunk, chunks);
      return (original_write as (...args: unknown[]) => boolean)(
        chunk,
        ...rest
      );
    }) as typeof res.write;

    res.end = ((chunk?: unknown, ...rest: unknown[]): typeof res => {
      if (chunk !== undefined) collect_chunk(chunk, chunks);
      return (original_end as (...args: unknown[]) => typeof res)(
        chunk,
        ...rest
      );
    }) as typeof res.end;

    res.once('finish', () => {
      this.emit(request, res, chunks, {
        traceId,
        requestId,
        mcpMethod,
        mcpName,
        start,
      });
    });
  }

  private emit(
    request: FastifyRequest,
    res: ServerResponse,
    chunks: Buffer[],
    line: {
      traceId: string;
      requestId: string | undefined;
      mcpMethod: string;
      mcpName: string | undefined;
      start: bigint;
    }
  ): void {
    const { traceId, requestId, mcpMethod, mcpName, start } = line;
    const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
    const bodyText = Buffer.concat(chunks).toString('utf8');
    const { outcome, jsonrpc_code } = classify_mcp_response(bodyText);
    const auth = (request.raw as unknown as RawRequestWithAuth).auth;
    const rawLevel = resolve_log_level(request.raw, res);

    const fields: Record<string, unknown> = {
      trace_id: traceId,
      mcp_method: mcpMethod,
      outcome,
      http_status: res.statusCode,
      duration_ms: Math.round(durationMs),
    };
    if (mcpName !== undefined) fields['mcp_name'] = mcpName;
    if (requestId !== undefined) fields['request_id'] = requestId;
    if (jsonrpc_code !== undefined) fields['jsonrpc_code'] = jsonrpc_code;
    if (auth?.clientId !== undefined && auth.clientId !== '') {
      fields['actor_id'] = auth.clientId;
      fields['auth_id'] = auth.clientId;
    }
    if (auth?.actorType !== undefined) fields['actor_type'] = auth.actorType;

    // ADR-MCP-0011 MCP-NFR-OBS-0002: warn for rejections, error for genuine
    // faults (resolve_log_level's own rule — see app.module.ts), info
    // otherwise. Written as explicit branches (not `this.logger[level]`) —
    // nestjs-pino's Logger has no index signature, and resolve_log_level's
    // declared return type is LevelWithSilent, which is not a Logger method.
    if (rawLevel === 'error') {
      this.logger.error({ event: EVENT, ...fields }, EVENT);
    } else if (rawLevel === 'warn') {
      this.logger.warn({ event: EVENT, ...fields }, EVENT);
    } else {
      this.logger.info({ event: EVENT, ...fields }, EVENT);
    }
  }
}
