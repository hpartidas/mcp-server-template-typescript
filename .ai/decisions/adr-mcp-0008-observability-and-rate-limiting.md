# ADR-MCP-0008: Structured Logging and Rate Limiting

**Date**: 2026-06
**Status**: Accepted

## Context

Two cross-cutting request-pipeline concerns are required by common service standards but were missing from the template, so every project scaffolded from it inherited the gap:

- **Observability**, the DOE minimum requires structured JSON logging with a request id and timestamps. Nest's default logger emits unstructured, non-correlatable lines.
- **Rate limiting**, `CLAUDE.md` / OWASP A04 require rate limiting on public endpoints. The template shipped none.

Both belong in the template itself, not in each project, so the secure/observable default propagates.

## Decision

**Structured logging:** use `nestjs-pino` (pino) as the application logger.

- `LoggerModule.forRootAsync` configured from `ConfigService`: `info` level in production, `debug` + `pino-pretty` locally.
- `pino-http` assigns a request id and logs each request/response; `req.headers.authorization` and `req.headers.cookie` are redacted (OWASP A09, never log credentials).
- `main.ts` calls `app.useLogger(app.get(Logger))` so all Nest logs flow through pino.

**Rate limiting:** use `@nestjs/throttler` as a global guard.

- `ThrottlerModule.forRoot([{ ttl: 15m, limit: 100 }])` registered with `APP_GUARD: ThrottlerGuard`, every Nest-routed route is rate-limited by default (deny-by-default posture). This template's only Nest-routed routes are health and the OAuth well-known routes.
- Health probes are exempt via `@SkipThrottle()` on `HealthController`, orchestrators poll them frequently.
- `/mcp` is mounted directly on the Fastify instance (ADR-0001), not through Nest's routing, so the global `ThrottlerGuard` never sees it. It has its own rate limiting instead: `McpHttpGuard` (`src/mcp/auth/mcp-http.guard.ts`) calls the SAME `ThrottlerStorage` provider this module registers, keyed by the caller's owner key (`<principal_kind>:<subject>`) for a verified request and by the socket address for one whose token did not verify (Amendment A2; before A2, `clientId` and `Mcp-Method`), so both throttlers share one backing store even though only one of them is a Nest guard.
- The default store is in-memory (per-instance). A multi-instance deployment needs a shared `ThrottlerStorage` implementation for both throttlers to agree across replicas; this template does not ship one (no Redis, see the persistence ADR, planned).

## Consequences

**Positive:**
- Correlatable, machine-parseable logs out of the box; secrets redacted by default
- Public endpoints are rate-limited by default; abuse needs an explicit opt-out, not an opt-in
- Both are configured once in the template and inherited by every project

**Negative:**
- pino's request id is per-instance, not a distributed trace id; true tracing (OpenTelemetry) is a later addition
- In-memory throttler does not share counts across instances; a multi-instance deployment needs a shared `ThrottlerStorage` implementation, not shipped by this template
- `pino-pretty` is a dev-only transport; production must not enable it (worker overhead)

## References

- `src/app.module.ts`: `LoggerModule` + `ThrottlerModule` + `APP_GUARD`
- `src/main.ts`: `app.useLogger(...)`
- `src/modules/health/health.controller.ts`: `@SkipThrottle()`
- `src/mcp/auth/mcp-http.guard.ts`: `/mcp`'s own throttling (owner key, or socket address before verification), sharing this module's `ThrottlerStorage`
- [OWASP Top 10](https://owasp.org/Top10/) (A04, A09)


---

## Amendment A1 (2026-09): narrowed to rate limiting

**Date**: 2026-09

This ADR covered two domains. Structured logging moves to ADR-MCP-0011 (Structured logging for MCP requests), which replaces the "Structured logging" part of the Decision above. This ADR now decides rate limiting only.

Changes to the rate limiting decision:

- Redis is removed from the template (the service template's ADR-0007 is not carried over). The throttler store stays in memory per instance. A deployment with more than one instance divides the effective limit by the instance count until a shared store is added through a new ADR.
- On `/mcp`, the throttler keys by the caller's owner key (`<principal_kind>:<subject>`, Amendment A2; before A2, the token subject plus the `Mcp-Method` header), so one caller cannot exhaust another caller's budget. Requests whose token does not verify key by client IP (Amendment A2).
- Rate-limit rejections log at `warn` (ADR-MCP-0011).
- Health probes stay exempt.

---

## Amendment A2 (2026-09): rate-limit key and order

**Date**: 2026-09

ADR-MCP-0010 Amendment A1 (MCP-FR-0011) gives every verified caller an owner key, `<principal_kind>:<subject>`, where `principal_kind` is `client` for a token with no user (ADR-MCP-0011's machine rule) and `user` otherwise. The `/mcp` throttler now keys a verified request by that owner key alone, and a request whose token did not verify by the socket address the server sees (`request.ip`, not a forwarded header). The key no longer includes the `Mcp-Method` header: it is client-supplied, and on the legacy leg the SDK does not cross-check it, so rotating it gave a fresh bucket per request. A user token and a machine token with the same subject string never share a budget.

The throttle runs directly after token verification, before the tenant gate and the dispatch scope check (ADR-MCP-0010 A1), so a refused request uses up the caller's budget like any other. The A1 bullet and the Decision bullet above state the new key.
