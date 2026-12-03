import { Injectable } from '@nestjs/common';

import type { ReportOutcome } from '@/common/observability/call-logger';
import { ConfigService } from '@/config/config.service';
import {
  is_verified_caller,
  type VerifiedCaller,
} from '@/mcp/auth/verified-caller';
import {
  UpstreamHttpClient,
  UpstreamTransportError,
  type UpstreamTransportFailure,
} from '@/upstream/upstream-http.client';

import {
  DirectoryLookupResponseSchema,
  type DirectoryItem,
} from './example-directory.model';

const UPSTREAM_NAME = 'example-directory';
const OPERATION = 'GET /lookup';

/** Thrown for every upstream failure the client cannot recover from. The
 * message is always safe to surface to a model — never the upstream's own
 * response body (MCP Rules § Upstream APIs). */
export class UpstreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpstreamError';
  }
}

/** Internal-only: a retryable upstream failure, carrying how long to wait
 * before the client's single retry. Never escapes {@link ExampleDirectoryClient.lookup}. */
class RetryableUpstreamError extends UpstreamError {
  constructor(
    public readonly delayMs: number,
    message: string
  ) {
    super(message);
    this.name = 'RetryableUpstreamError';
  }
}

const RETRY_BASE_DELAY_MS = 200;

/** ADR-MCP-0010 A1 MCP-FR-0011: headers that name the caller to the
 * upstream. They sit beside the server's own credential; the caller's MCP
 * token is never sent. */
export const CALLER_SUBJECT_HEADER = 'X-Caller-Subject';
export const CALLER_TENANT_HEADER = 'X-Caller-Tenant';
/** The caller's `principal_kind`: `client` for a token with no user (no
 * `sub`, or `sub` equal to `client_id`, or `sub` equal to `azp`), `user`
 * otherwise. */
export const CALLER_KIND_HEADER = 'X-Caller-Kind';
/** One try plus the single retry `lookup` performs. */
const MAX_ATTEMPTS = 2;

/**
 * One client per external API (MCP Rules § Upstream APIs). Uses its own
 * credential (`UPSTREAM_API_KEY`) from config — never the caller's MCP
 * bearer token. The base URL is fixed from config; no caller-supplied host
 * or path segment ever reaches a request (SSRF).
 *
 * This is a template example against a fake, documented contract (see
 * example-directory.model.ts) — not a real public API.
 */
@Injectable()
export class ExampleDirectoryClient {
  constructor(
    private readonly config: ConfigService,
    private readonly http: UpstreamHttpClient
  ) {}

  /**
   * One idempotent GET, retried at most once on a retryable status (429 or
   * 5xx), honoring `Retry-After` when present. A network failure that is not
   * a timeout is never retried here — only a response we actually received
   * and judged retryable is. Every attempt is logged through the shared call
   * logger (ADR-MCP-0011 Amendment A1, MCP-NFR-OBS-0003) as its own
   * `call.start`/`call.end` pair, `attempt` 1 then 2 on a retry, each
   * carrying the SAME `trace_id` (the request-scoped id from
   * trace-context.ts — never passed in as a parameter).
   *
   * `caller` is the verified caller from the auth context (ADR-MCP-0010 A1
   * MCP-FR-0011). Only the auth module can build one; a value that got past
   * the type checker some other way (a cast) is refused before any request.
   */
  async lookup(
    caller: VerifiedCaller,
    query: string
  ): Promise<DirectoryItem | null> {
    if (!is_verified_caller(caller)) {
      throw new UpstreamError('upstream call refused: caller is not verified');
    }
    const url = this.build_url(query);
    try {
      return await this.request(url, caller, 1);
    } catch (err) {
      if (!(err instanceof RetryableUpstreamError)) throw err;
      await sleep(err.delayMs);
      try {
        return await this.request(url, caller, MAX_ATTEMPTS);
      } catch (retryErr) {
        throw retryErr instanceof RetryableUpstreamError
          ? new UpstreamError('upstream directory service returned an error')
          : retryErr;
      }
    }
  }

  private build_url(query: string): URL {
    const url = new URL('/lookup', this.config.config.upstreamBaseUrl);
    url.searchParams.set('query', query);
    return url;
  }

  /**
   * One HTTP attempt, sent through the shared {@link UpstreamHttpClient},
   * which wraps it end to end in the call logger and owns the timeout, the
   * redirect refusal and the `traceparent` header. `attempt` is 1 for the
   * first try, 2 for the single retry `lookup` performs. `read_response`
   * reports its own outcome before returning or throwing, per ADR-MCP-0011
   * Amendment A1's outcome vocabulary.
   */
  private async request(
    url: URL,
    caller: VerifiedCaller,
    attempt: number
  ): Promise<DirectoryItem | null> {
    const { upstreamApiKey, upstreamTimeoutMs } = this.config.config;
    try {
      return await this.http.send(
        {
          target: UPSTREAM_NAME,
          operation: OPERATION,
          attempt,
          finalAttempt: attempt >= MAX_ATTEMPTS,
          method: 'GET',
          url,
          headers: {
            // The client's own credential, never the caller's MCP token.
            Authorization: `Bearer ${upstreamApiKey}`,
            Accept: 'application/json',
            ...caller_headers(caller),
          },
          timeoutMs: upstreamTimeoutMs,
        },
        (response, report) => read_response(response, report)
      );
    } catch (err) {
      if (err instanceof UpstreamTransportError) {
        throw new UpstreamError(TRANSPORT_MESSAGES[err.failure]);
      }
      throw err;
    }
  }
}

/** ADR-MCP-0010 A1 MCP-FR-0011: the verified caller, named to the
 * upstream. The subject grammar keeps every value header-safe. */
function caller_headers(caller: VerifiedCaller): Record<string, string> {
  return {
    [CALLER_SUBJECT_HEADER]: caller.subject,
    [CALLER_KIND_HEADER]: caller.principal_kind,
    ...(caller.tenant !== undefined
      ? { [CALLER_TENANT_HEADER]: caller.tenant }
      : {}),
  };
}

const TRANSPORT_MESSAGES: Record<UpstreamTransportFailure, string> = {
  timeout: 'upstream directory service timed out',
  network_error: 'could not reach the upstream directory service',
  unexpected_redirect:
    'upstream directory service returned an unexpected redirect',
};

async function read_response(
  response: Response,
  report: ReportOutcome
): Promise<DirectoryItem | null> {
  if (response.status === 429) {
    const delayMs =
      parse_retry_after_ms(response.headers.get('retry-after')) ??
      RETRY_BASE_DELAY_MS;
    report({ outcome: 'rate_limited', status: response.status });
    throw new RetryableUpstreamError(
      delayMs,
      'upstream directory service returned a retryable error'
    );
  }

  if (response.status >= 500) {
    const delayMs =
      parse_retry_after_ms(response.headers.get('retry-after')) ??
      RETRY_BASE_DELAY_MS;
    report({
      outcome: 'error',
      status: response.status,
      errorCategory: 'server_error',
    });
    throw new RetryableUpstreamError(
      delayMs,
      'upstream directory service returned a retryable error'
    );
  }

  if (!response.ok) {
    // Never log/forward the response body: status + duration only.
    report({
      outcome: 'error',
      status: response.status,
      errorCategory: 'client_error',
    });
    throw new UpstreamError('upstream directory service returned an error');
  }

  const body: unknown = await response.json();
  const parsed = DirectoryLookupResponseSchema.safeParse(body);
  if (!parsed.success) {
    report({
      outcome: 'invalid_response',
      status: response.status,
      errorCategory: 'schema_validation',
    });
    throw new UpstreamError(
      'upstream directory service returned an unexpected response'
    );
  }

  report({ outcome: 'ok', status: response.status });
  return parsed.data.item;
}

function parse_retry_after_ms(value: string | null): number | undefined {
  if (value === null) return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
