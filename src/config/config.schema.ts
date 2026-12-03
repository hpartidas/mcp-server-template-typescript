import { z } from 'zod';

import { is_valid_scope, SCOPE_GRAMMAR } from '@/mcp/auth/scope-grammar';

// Development-only fallbacks. Convenient locally; rejected in production by
// the refinement below so a missing/placeholder value fails fast instead of
// silently pointing a production deploy at a fake issuer or database.
export const DEV_DATABASE_URL =
  'postgresql://postgres:postgres@localhost:5432/app?schema=public';
export const DEV_DIRECT_DATABASE_URL = DEV_DATABASE_URL;
export const DEV_MCP_RESOURCE_URL = 'http://localhost:3000/mcp';
export const DEV_AUTH_ISSUER = 'https://dev-issuer.example.test';
export const DEV_AUTH_JWKS_URL =
  'https://dev-issuer.example.test/.well-known/jwks.json';
// >= 32 bytes (RequestStateCodecOptions.key requirement, ADR-MCP-0001 MCP-NFR-SEC-0003).
export const DEV_MCP_REQUEST_STATE_KEY =
  'dev-only-request-state-hmac-key-32-bytes-min-change-me';
export const DEV_UPSTREAM_BASE_URL = 'https://example.test/api';
export const DEV_UPSTREAM_API_KEY = 'dev-upstream-api-key';

// DB connection pool size per service instance. A small default keeps
// a service from over-consuming a SHARED Postgres/pooler connection ceiling —
// the footprint multiplies as `instances × max`. Default 4 in development and
// test only; ADR-MCP-0012 MCP-NFR-AVAIL-0002 requires production to set both
// DATABASE_POOL_MAX and DATABASE_STATEMENT_TIMEOUT_MS explicitly (below), so
// a deployment can never silently run on a size chosen for a different
// database — tune per env so `instances × DATABASE_POOL_MAX ≤ DB max
// connections`.
export const DEFAULT_DATABASE_POOL_MAX = 4;
// A slow or runaway query must not hold a pooled connection forever. No
// default in production (required, see above); development/test default to
// 30s, generous enough not to trip local work.
export const DEFAULT_DATABASE_STATEMENT_TIMEOUT_MS = 30_000;

export const DEFAULT_MCP_MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024; // 4 MiB — matches the SDK's own default
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 5000;

const WILDCARD = '*';

// Loopback by default, so a server started on a laptop is not reachable
// from the network. Containers set HOST=0.0.0.0 (Dockerfile, compose).
export const DEFAULT_HOST = '127.0.0.1';

// ADR-MCP-0009 A1 MCP-NFR-SEC-0016: a recorded typ exception needs a reason a
// reviewer can read, not a placeholder.
export const MIN_TYP_EXCEPTION_REASON_LENGTH = 20;

/** Parse a comma-separated env var into a trimmed, non-empty string list. */
function csv(
  defaultValue: string[]
): z.ZodPipe<
  z.ZodOptional<z.ZodString>,
  z.ZodTransform<string[], string | undefined>
> {
  return z
    .string()
    .optional()
    .transform((raw, ctx) => {
      if (raw === undefined) return defaultValue;
      const values = raw
        .split(',')
        .map((v) => v.trim())
        .filter((v) => v.length > 0);
      if (values.length === 0) {
        ctx.addIssue({ code: 'custom', message: 'must not be empty' });
        return z.NEVER;
      }
      return values;
    });
}

export const configSchema = z
  .object({
    nodeEnv: z
      .enum(['development', 'production', 'test'])
      .default('development'),
    port: z.coerce.number().int().positive().default(3000),
    // Interface the HTTP server binds to (main.ts).
    host: z.string().min(1).default(DEFAULT_HOST),

    // Persistence (ADR-MCP-0004 / ADR-MCP-0012): Supabase Postgres.
    // DATABASE_URL is the pooled runtime connection; DIRECT_DATABASE_URL is
    // the direct connection migrations use (avoids prepared-statement issues
    // with a transaction-mode pooler).
    databaseUrl: z.string().min(1).default(DEV_DATABASE_URL),
    directDatabaseUrl: z.string().min(1).default(DEV_DIRECT_DATABASE_URL),
    // No .default() here — production requiring an explicit value (below)
    // needs to distinguish "unset" from "set to the same number the default
    // would have been"; the default itself is filled in by the .transform
    // after superRefine, once we know it's safe to (dev/test only).
    databasePoolMax: z.coerce.number().int().positive().optional(),
    databaseStatementTimeoutMs: z.coerce.number().int().positive().optional(),

    // MCP transport (ADR-MCP-0001). Hostnames only (port-agnostic), never a
    // wildcard — see the unconditional refinement below (MCP-NFR-SEC-0001).
    mcpAllowedOrigins: csv(['localhost', '127.0.0.1']),
    mcpAllowedHosts: csv(['localhost', '127.0.0.1']),
    // Canonical server URL — the required token audience (RFC 8707) and the
    // `resource` value in the Protected Resource Metadata document.
    mcpResourceUrl: z.url().default(DEV_MCP_RESOURCE_URL),
    mcpMaxRequestBodyBytes: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_MCP_MAX_REQUEST_BODY_BYTES),
    // HMAC-SHA256 key for the MRTR requestState codec — must be >= 32 bytes.
    mcpRequestStateKey: z.string().min(1).default(DEV_MCP_REQUEST_STATE_KEY),

    // Auth: generic OAuth 2.1 / JWKS resource server (ADR-MCP-0009). No
    // vendor coupling — any issuer that publishes a JWKS.
    authIssuer: z.url().default(DEV_AUTH_ISSUER),
    authJwksUrl: z.url().default(DEV_AUTH_JWKS_URL),
    // Endpoint-wide required scopes (on top of each tool's own scopeChallenge).
    // Each must match the scope grammar (refinement below).
    authRequiredScopes: csv([]),
    // ADR-MCP-0009 A1 MCP-NFR-SEC-0016: the RFC 9068 `typ: at+jwt` check is
    // on unless all three exception settings are present and consistent
    // (refinement below). Only the literal strings "true" and "false".
    authRequireAtJwtTyp: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    authTypExceptionReason: z.string().optional(),
    authTypExceptionIssuer: z.string().optional(),
    // ADR-MCP-0010 A1 MCP-NFR-SEC-0019: name of the claim that carries the
    // caller's tenant. Unset means single-tenant.
    authTenantClaim: z.string().min(1).max(256).optional(),

    // Upstream example client (src/upstream/) — its own credentials, never
    // the caller's MCP token.
    upstreamBaseUrl: z.url().default(DEV_UPSTREAM_BASE_URL),
    upstreamApiKey: z.string().min(1).default(DEV_UPSTREAM_API_KEY),
    upstreamTimeoutMs: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_UPSTREAM_TIMEOUT_MS),
  })
  .superRefine((cfg, ctx) => {
    // Unconditional — every environment, not just production. A wildcard
    // here disables DNS-rebinding protection outright (MCP-NFR-SEC-0001).
    if (cfg.mcpAllowedOrigins.includes(WILDCARD)) {
      ctx.addIssue({
        code: 'custom',
        path: ['mcpAllowedOrigins'],
        message:
          'MCP_ALLOWED_ORIGINS must not contain "*" — list explicit hostnames (ADR-MCP-0001 MCP-NFR-SEC-0001).',
      });
    }
    if (cfg.mcpAllowedHosts.includes(WILDCARD)) {
      ctx.addIssue({
        code: 'custom',
        path: ['mcpAllowedHosts'],
        message:
          'MCP_ALLOWED_HOSTS must not contain "*" — list explicit hostnames (ADR-MCP-0001 MCP-NFR-SEC-0001).',
      });
    }
    // Unconditional — the HMAC key MUST be >= 32 bytes (RequestStateCodecOptions),
    // and a short key is never safe to promote to production later.
    if (Buffer.byteLength(cfg.mcpRequestStateKey, 'utf8') < 32) {
      ctx.addIssue({
        code: 'custom',
        path: ['mcpRequestStateKey'],
        message:
          'MCP_REQUEST_STATE_KEY must be at least 32 bytes (HMAC-SHA256 key, ADR-MCP-0001 MCP-NFR-SEC-0003).',
      });
    }

    // Unconditional — ADR-MCP-0010 MCP-NFR-SEC-0018. Token scopes outside
    // the grammar are ignored, so a required scope outside it could never
    // be satisfied and would lock every caller out.
    for (const scope of cfg.authRequiredScopes) {
      if (!is_valid_scope(scope)) {
        ctx.addIssue({
          code: 'custom',
          path: ['authRequiredScopes'],
          message: `AUTH_REQUIRED_SCOPES entry "${scope}" must match ${SCOPE_GRAMMAR.source} (ADR-MCP-0010 MCP-NFR-SEC-0018).`,
        });
      }
    }

    // Unconditional — ADR-MCP-0009 A1 MCP-NFR-SEC-0016. The typ check is off
    // only with all three settings, bound to the current issuer. Any partial
    // combination fails in every environment.
    if (cfg.authRequireAtJwtTyp) {
      if (
        cfg.authTypExceptionReason !== undefined ||
        cfg.authTypExceptionIssuer !== undefined
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['authRequireAtJwtTyp'],
          message:
            'AUTH_TYP_EXCEPTION_REASON / AUTH_TYP_EXCEPTION_ISSUER are set but AUTH_REQUIRE_AT_JWT_TYP is not "false". Set all three or none (ADR-MCP-0009 MCP-NFR-SEC-0016).',
        });
      }
    } else {
      if (
        (cfg.authTypExceptionReason ?? '').trim().length <
        MIN_TYP_EXCEPTION_REASON_LENGTH
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['authTypExceptionReason'],
          message: `AUTH_REQUIRE_AT_JWT_TYP=false requires AUTH_TYP_EXCEPTION_REASON of at least ${MIN_TYP_EXCEPTION_REASON_LENGTH} characters (ADR-MCP-0009 MCP-NFR-SEC-0016).`,
        });
      }
      if (cfg.authTypExceptionIssuer !== cfg.authIssuer) {
        ctx.addIssue({
          code: 'custom',
          path: ['authTypExceptionIssuer'],
          message:
            'AUTH_REQUIRE_AT_JWT_TYP=false requires AUTH_TYP_EXCEPTION_ISSUER to equal AUTH_ISSUER exactly (ADR-MCP-0009 MCP-NFR-SEC-0016).',
        });
      }
    }

    if (cfg.nodeEnv !== 'production') return;

    // ADR-MCP-0009 A1 MCP-NFR-SEC-0017: signing keys fetched over plain
    // HTTP can be replaced in transit.
    if (new URL(cfg.authIssuer).protocol !== 'https:') {
      ctx.addIssue({
        code: 'custom',
        path: ['authIssuer'],
        message:
          'AUTH_ISSUER must be HTTPS in production (ADR-MCP-0009 MCP-NFR-SEC-0017).',
      });
    }
    if (new URL(cfg.authJwksUrl).protocol !== 'https:') {
      ctx.addIssue({
        code: 'custom',
        path: ['authJwksUrl'],
        message:
          'AUTH_JWKS_URL must be HTTPS in production (ADR-MCP-0009 MCP-NFR-SEC-0017).',
      });
    }

    if (cfg.databaseUrl === DEV_DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['databaseUrl'],
        message: 'DATABASE_URL must be set explicitly in production.',
      });
    }
    if (cfg.directDatabaseUrl === DEV_DIRECT_DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['directDatabaseUrl'],
        message: 'DIRECT_DATABASE_URL must be set explicitly in production.',
      });
    }
    if (cfg.mcpResourceUrl === DEV_MCP_RESOURCE_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['mcpResourceUrl'],
        message: 'MCP_RESOURCE_URL must be set explicitly in production.',
      });
    }
    if (cfg.authIssuer === DEV_AUTH_ISSUER) {
      ctx.addIssue({
        code: 'custom',
        path: ['authIssuer'],
        message: 'AUTH_ISSUER must be set explicitly in production.',
      });
    }
    if (cfg.authJwksUrl === DEV_AUTH_JWKS_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['authJwksUrl'],
        message: 'AUTH_JWKS_URL must be set explicitly in production.',
      });
    }
    if (cfg.mcpRequestStateKey === DEV_MCP_REQUEST_STATE_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['mcpRequestStateKey'],
        message: 'MCP_REQUEST_STATE_KEY must be set explicitly in production.',
      });
    }
    if (cfg.upstreamBaseUrl === DEV_UPSTREAM_BASE_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['upstreamBaseUrl'],
        message: 'UPSTREAM_BASE_URL must be set explicitly in production.',
      });
    }
    if (cfg.upstreamApiKey === DEV_UPSTREAM_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['upstreamApiKey'],
        message: 'UPSTREAM_API_KEY must be set explicitly in production.',
      });
    }
    // ADR-MCP-0012 MCP-NFR-AVAIL-0002: no deployment may run on a pool size
    // or statement timeout chosen for a different database.
    if (cfg.databasePoolMax === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['databasePoolMax'],
        message: 'DATABASE_POOL_MAX must be set explicitly in production.',
      });
    }
    if (cfg.databaseStatementTimeoutMs === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['databaseStatementTimeoutMs'],
        message:
          'DATABASE_STATEMENT_TIMEOUT_MS must be set explicitly in production.',
      });
    }
    // ADR-MCP-0013 MCP-NFR-SEC-0012: an upstream base URL configured as
    // plain HTTP in production sends credentials and responses unencrypted.
    if (new URL(cfg.upstreamBaseUrl).protocol !== 'https:') {
      ctx.addIssue({
        code: 'custom',
        path: ['upstreamBaseUrl'],
        message: 'UPSTREAM_BASE_URL must be HTTPS in production.',
      });
    }
  })
  // Fills in the dev/test-only defaults for the two fields production
  // requires explicitly (superRefine above already guarantees they are
  // defined whenever nodeEnv is production, so this only ever fires for
  // development/test).
  .transform((cfg) => ({
    ...cfg,
    databasePoolMax: cfg.databasePoolMax ?? DEFAULT_DATABASE_POOL_MAX,
    databaseStatementTimeoutMs:
      cfg.databaseStatementTimeoutMs ?? DEFAULT_DATABASE_STATEMENT_TIMEOUT_MS,
  }));

export type Config = z.infer<typeof configSchema>;
