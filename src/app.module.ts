import type { IncomingMessage, ServerResponse } from 'node:http';
import { hostname } from 'node:os';

import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import type { LevelWithSilent } from 'pino';
import type { Options as PinoHttpOptions } from 'pino-http';

import { SERVER_NAME, SERVER_VERSION } from './mcp/mcp-server.factory';
import {
  serialize_request,
  serialize_response,
} from './common/observability/log-request-fields';
import {
  recorded_trace_id,
  resolve_trace_id,
} from './mcp/observability/trace-id';

import { ConfigModule } from './config/config.module';
import { ConfigService } from './config/config.service';
import { McpModule } from './mcp/mcp.module';
import { HealthModule } from './modules/health/health.module';
import { PrismaModule } from './prisma/prisma.module';

// Re-exported for existing importers (app.module.spec.ts, this file's own
// pino genReqId wiring below) — the resolver itself now lives in
// trace-id.ts (see its doc) so mcp.module.ts can use it without a circular
// import back through app.module.ts.
export { resolve_trace_id };

// General-purpose rate limit for any Nest-routed route (health, the
// well-known PRM routes): 100 requests / 15 minutes per client. /mcp is
// mounted directly on Fastify (ADR-MCP-0001) and is NOT Nest-routed, so this
// guard never sees it — its own rate limiting is McpHttpGuard, keyed by
// caller + Mcp-Method (see src/mcp/auth/mcp-http.guard.ts).
const RATE_LIMIT_TTL_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX = 100;

/**
 * Whether the pino-pretty transport can be resolved at runtime. pino-pretty is
 * a devDependency (dev-only human-readable logging) and is pruned from the
 * production Docker image, so the transport MUST be guarded on actual
 * resolvability — not on NODE_ENV alone. A pruned image running with
 * NODE_ENV=development would otherwise select a transport target that pino
 * cannot load and crash-loop the process with "unable to determine transport
 * target for pino-pretty".
 * Plain structured JSON logging is the safe fallback whenever it is absent.
 *
 * The resolver is injectable so both branches are unit-testable without
 * mutating the module registry.
 */
export function isPrettyTransportResolvable(
  // require.resolve only locates a file; it loads nothing. node:module
  // (createRequire) is banned under src/ as a module loader.
  resolve: (id: string) => string = (id) => require.resolve(id)
): boolean {
  try {
    resolve('pino-pretty');
    return true;
  } catch {
    return false;
  }
}

// ADR-MCP-0011 MCP-NFR-OBS-0002: expected rejections log at warn (they feed
// no alert), genuine faults log at error. 401/403/405/429 are exactly the
// rejection classes this template returns on its own request path (auth,
// scope, Origin/Host, method-not-allowed, rate limit); anything the SDK or
// application did not anticipate (5xx, or an error object attached by
// Fastify) is a fault.
export function resolve_log_level(
  _req: IncomingMessage,
  res: ServerResponse,
  err?: Error
): LevelWithSilent {
  if (err !== undefined || res.statusCode >= 500) return 'error';
  if ([401, 403, 405, 429].includes(res.statusCode)) return 'warn';
  return 'info';
}

// ADR-MCP-0011 MCP-NFR-SEC-0010: no log line may contain a tool argument,
// tool result, inputResponses, requestState, a request/response body, or an
// access token — regardless of where in the logged object it appears.
// pino's own `redact` option only matches FIXED paths (e.g.
// `req.headers.authorization`), which cannot express "this key name,
// wherever it occurs" for data whose shape callers control (a nested tool
// argument, an arbitrary object a future log call passes). A `formatters.log`
// hook runs on every log call's object and lets us censor by key name alone,
// recursively, as a second, independent layer under the explicit `redact`
// paths above.
const SENSITIVE_KEY_NAMES = new Set([
  'token',
  'access_token',
  'accesstoken',
  // An upstream API key, by every spelling a log call might use.
  'apikey',
  'api_key',
  'x-api-key',
  'password',
  'secret',
  'requeststate',
  'inputresponses',
]);
const REDACTED = '[Redacted]';
const MAX_REDACTION_DEPTH = 8;

export function redact_sensitive_keys(value: unknown, depth = 0): unknown {
  if (
    depth >= MAX_REDACTION_DEPTH ||
    value === null ||
    typeof value !== 'object'
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact_sensitive_keys(item, depth + 1));
  }
  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    result[key] = SENSITIVE_KEY_NAMES.has(key.toLowerCase())
      ? REDACTED
      : redact_sensitive_keys(val, depth + 1);
  }
  return result;
}

/** pino-http `customProps`: `{ trace_id }` on the "request completed"
 * line, which pino-http writes when the response has finished, and `{}`
 * earlier. The id is the one the /mcp hook resolved for the request, or,
 * on routes that hook does not see (health, well-known), a fresh
 * resolution from the request's headers. */
export function trace_id_on_completion(
  req: IncomingMessage,
  res: ServerResponse
): Record<string, string> {
  // `writableEnded`, not `writableFinished`: pino-http may log before the
  // stream reports finished, and the in-memory test response never does.
  if (!res.writableEnded) return {};
  return { trace_id: recorded_trace_id(req) ?? resolve_trace_id(req) };
}

/** pino `timestamp` option: writes the ADR-MCP-0011 base field
 * `"timestamp"` as an ISO 8601 string. */
export function iso_timestamp(): string {
  return `,"timestamp":"${new Date().toISOString()}"`;
}

/**
 * pino-http options per environment: 'info' in production, 'debug'
 * elsewhere; human-readable pino-pretty transport ONLY in development AND ONLY
 * when pino-pretty is actually resolvable (never in production — worker
 * overhead — and not in tests). When development runs an image without
 * pino-pretty, we fall back to plain JSON logging rather than crash (see
 * isPrettyTransportResolvable).
 *
 * Also implements the ADR-MCP-0011 pieces that plug directly into pino-http:
 * base fields (service/environment/release), `trace_id` (genReqId, labeled
 * via customAttributeKeys), warn/error level rules (customLogLevel), and the
 * key-name redaction layer (formatters.log) on top of the fixed-path
 * `redact` option.
 *
 * `stream` is test-only: passing a `DestinationStream` here (and to
 * nestjs-pino's `PARAMS_PROVIDER_TOKEN`, which forwards it the same way —
 * see test/mcp/support/mcp-test-app.ts) captures every line an e2e test's
 * app writes, real base fields, real redaction and all, in memory instead of
 * on stdout. Never set in the production factory below.
 */
export function buildPinoHttpOptions(
  nodeEnv: 'development' | 'production' | 'test',
  prettyResolvable: boolean = isPrettyTransportResolvable(),
  stream?: PinoHttpOptions['stream']
): PinoHttpOptions {
  const usePrettyTransport = nodeEnv === 'development' && prettyResolvable;
  return {
    level: nodeEnv === 'production' ? 'info' : 'debug',
    // Overrides pino's default `base` ({pid, hostname}) — keep both
    // explicitly, plus the ADR-MCP-0011 base fields.
    base: {
      pid: process.pid,
      hostname: hostname(),
      service: SERVER_NAME,
      environment: nodeEnv,
      release: SERVER_VERSION,
    },
    // ADR-MCP-0011 Decision: the base fields are named `timestamp` (ISO 8601)
    // and `message`, not pino's defaults `time` (epoch ms) and `msg`.
    messageKey: 'message',
    timestamp: iso_timestamp,
    genReqId: resolve_trace_id,
    customAttributeKeys: { reqId: 'trace_id' },
    // ADR-MCP-0011 Decision header allowlist: every line carries only the
    // method, the path and the allowlisted headers (log-request-fields.ts).
    serializers: { req: serialize_request, res: serialize_response },
    // The "request completed" line gets the request's trace_id. It is added
    // at response finish only: during the request, the call and mcp.request
    // lines already carry trace_id themselves, and a second binding would
    // write the key twice.
    customProps: trace_id_on_completion,
    customLogLevel: resolve_log_level,
    formatters: {
      log: (obj: Record<string, unknown>) =>
        redact_sensitive_keys(obj) as Record<string, unknown>,
    },
    // Never log credentials/secrets — see OWASP A09. `req.headers.mcp-name`
    // and `mcp-protocol-version` are not secrets and stay unredacted so a
    // request log line is still useful for MCP traffic.
    redact: ['req.headers.authorization', 'req.headers.cookie'],
    autoLogging: true,
    ...(usePrettyTransport
      ? {
          transport: {
            target: 'pino-pretty',
            // pino-pretty reads pino's default key names unless told the
            // ADR-MCP-0011 ones.
            options: {
              singleLine: true,
              messageKey: 'message',
              timestampKey: 'timestamp',
            },
          },
        }
      : {}),
    ...(stream !== undefined ? { stream } : {}),
  };
}

@Module({
  imports: [
    ConfigModule,
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        pinoHttp: buildPinoHttpOptions(config.config.nodeEnv),
      }),
    }),
    ThrottlerModule.forRoot([
      { ttl: RATE_LIMIT_TTL_MS, limit: RATE_LIMIT_MAX },
    ]),
    PrismaModule,
    HealthModule,
    McpModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
