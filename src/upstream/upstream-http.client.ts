import { Inject, Injectable, Optional } from '@nestjs/common';
// Real (non type-only) imports: NestJS DI needs the class references in
// emitted metadata (see mcp-server.factory.ts's comment).
import { PinoLogger } from 'nestjs-pino';

import {
  with_call_logging,
  type ReportOutcome,
} from '@/common/observability/call-logger';
import {
  get_trace_id,
  new_trace_id,
  run_with_trace_context,
} from '@/common/observability/trace-context';
import { ConfigService } from '@/config/config.service';
import { build_traceparent_header } from '@/mcp/observability/trace-id';

export type UpstreamHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** One HTTP attempt against an upstream API. */
export interface UpstreamHttpRequest {
  /** The upstream client's name, logged as `target`. */
  target: string;
  /** Method and path template (`GET /lookup`), never filled-in values. */
  operation: string;
  /** 1 for the first attempt; a retry is a new request with attempt + 1. */
  attempt: number;
  /** True when no retry follows this attempt. A `rate_limited` outcome on
   * the final attempt is a failure after retries and logs at `error`
   * (ADR-MCP-0011 Amendment A1, Levels). */
  finalAttempt: boolean;
  method: UpstreamHttpMethod;
  /** Built by the calling client from its configured base URL. */
  url: URL;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
}

/** Why an attempt produced no usable response. The calling client maps it
 * to its own safe error; the call.end line already carries the outcome. */
export type UpstreamTransportFailure =
  'timeout' | 'network_error' | 'unexpected_redirect';

export class UpstreamTransportError extends Error {
  constructor(public readonly failure: UpstreamTransportFailure) {
    super(`upstream transport failure: ${failure}`);
    this.name = 'UpstreamTransportError';
  }
}

/** The network function the client sends through. Production uses the
 * global `fetch`; a test binds {@link UPSTREAM_TRANSPORT} to a stub. Either
 * way it runs only inside `with_call_logging`. */
export type UpstreamTransport = (
  url: URL,
  init: RequestInit
) => Promise<Response>;

/** DI token for a test transport. Passing a transport when the config or
 * `process.env.NODE_ENV` says production fails construction
 * ({@link UpstreamTransportInProductionError}). */
export const UPSTREAM_TRANSPORT = Symbol('UPSTREAM_TRANSPORT');

/** A transport was bound in production. The global `fetch` is the only
 * production transport, so a bound one would replace the network with
 * code that could report `ok` for a call that never left the process. */
export class UpstreamTransportInProductionError extends Error {
  constructor() {
    super(
      'UPSTREAM_TRANSPORT is test-only and must not be bound in production'
    );
    this.name = 'UpstreamTransportInProductionError';
  }
}

/** Reads a response the transport accepted and reports its outcome through
 * `report` before it returns or throws. */
export type UpstreamResponseHandler<T> = (
  response: Response,
  report: ReportOutcome
) => Promise<T>;

/**
 * The shared HTTP class (ADR-MCP-0011 Amendment A1, MCP-NFR-OBS-0003).
 * Upstream clients send their requests through {@link send}, which runs the
 * whole attempt, response handling included, inside
 * {@link with_call_logging}, so each attempt sent this way logs one
 * call.start and one call.end line.
 *
 * The raw call is the ES private method `#fetch`, which no subclass and no
 * other class can name (`tsc`): {@link send} is the way in, and it always
 * wraps. The global `fetch` is allowed in this file only.
 * eslint.config.mjs bans the forms listed in its CALL_LOGGING_BANS export
 * in every `src/` file, this one included (`#fetch` needs only the global
 * `fetch`); a form not on that list is caught in review. And
 * test/ci/architecture-gates.spec.ts fails on a `fetch` reference outside
 * `#fetch` or a `#fetch` reference that is not a direct call inside the
 * `with_call_logging` callback.
 *
 * It also owns the transport rules every upstream shares: a timeout per
 * attempt; `redirect: 'manual'`, with any 3xx and any response marked
 * `redirected` treated as a failure, whatever the transport
 * (ADR-MCP-0013 MCP-NFR-SEC-0012); and a `traceparent` header carrying the
 * request's trace id on every attempt (ADR-MCP-0011 Decision).
 */
@Injectable()
export class UpstreamHttpClient {
  readonly #pinoLogger: PinoLogger;
  readonly #transport: UpstreamTransport | undefined;

  constructor(
    config: ConfigService,
    pinoLogger: PinoLogger,
    @Optional() @Inject(UPSTREAM_TRANSPORT) transport?: UpstreamTransport
  ) {
    // Either signal refuses: a factory can hand in a fake ConfigService,
    // but not change the process environment it runs in.
    const production =
      config.config.nodeEnv === 'production' ||
      process.env['NODE_ENV'] === 'production';
    if (transport !== undefined && production) {
      throw new UpstreamTransportInProductionError();
    }
    this.#pinoLogger = pinoLogger;
    this.#transport = transport;
  }

  async send<T>(
    request: UpstreamHttpRequest,
    handle: UpstreamResponseHandler<T>
  ): Promise<T> {
    // Outside a request (a script, startup), give this attempt its own
    // trace id, so its call lines and its traceparent still share one.
    const traceId = get_trace_id();
    if (traceId === undefined) {
      return run_with_trace_context(new_trace_id(), () =>
        this.send(request, handle)
      );
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      return await with_call_logging(
        { pinoLogger: this.#pinoLogger },
        {
          target: request.target,
          operation: request.operation,
          attempt: request.attempt,
          finalAttempt: request.finalAttempt,
        },
        async (report) => {
          const init = build_init(request, traceId, controller.signal);
          let response: Response;
          try {
            response = await this.#fetch(request.url, init);
          } catch {
            const timedOut = controller.signal.aborted;
            report(
              timedOut
                ? { outcome: 'timeout' }
                : { outcome: 'error', errorCategory: 'network_error' }
            );
            throw new UpstreamTransportError(
              timedOut ? 'timeout' : 'network_error'
            );
          }

          // ADR-MCP-0013 MCP-NFR-SEC-0012: the request is sent with
          // `redirect: 'manual'`, so a 3xx here is the redirect itself, not
          // yet followed. Following it would resend the request, credential
          // included, to a host we never configured. `redirected` catches a
          // transport that followed one anyway.
          if (
            response.redirected ||
            (response.status >= 300 && response.status < 400)
          ) {
            report({
              outcome: 'invalid_response',
              status: response.status,
              errorCategory: 'unexpected_redirect',
            });
            throw new UpstreamTransportError('unexpected_redirect');
          }

          return handle(response, report);
        }
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  /** The only `fetch` call in `src/`. ES private: callable only from
   * inside this class, and only from the `with_call_logging` callback in
   * {@link send} (test/ci/architecture-gates.spec.ts). */
  #fetch(url: URL, init: RequestInit): Promise<Response> {
    return this.#transport !== undefined
      ? this.#transport(url, init)
      : fetch(url, init);
  }
}

function build_init(
  request: UpstreamHttpRequest,
  traceId: string,
  signal: AbortSignal
): RequestInit {
  // ADR-MCP-0011 Decision: every outbound call carries `traceparent` with
  // the same trace id this attempt's call lines carry.
  const headers: Record<string, string> = {
    ...request.headers,
    traceparent: build_traceparent_header(traceId),
  };
  const init: RequestInit = {
    method: request.method,
    headers,
    signal,
    // ADR-MCP-0013 MCP-NFR-SEC-0012 (SSRF): never auto-follow a redirect.
    redirect: 'manual',
  };
  if (request.body !== undefined) init.body = request.body;
  return init;
}
