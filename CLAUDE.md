# AI Development Standards

This is mcp-server-template-typescript, the TypeScript template for remote Model Context Protocol (MCP) servers. It serves MCP spec revision 2026-07-28 over Streamable HTTP with `@modelcontextprotocol/server` 2.x, on NestJS 11 and Fastify, with Prisma 7 on Supabase Postgres and Zod validation. Servers made from it expose tools that call external APIs and tools that read a database.

The founding decision is ADR-MCP-0001 (`.ai/decisions/adr-mcp-0001-stateless-mcp-server-streamable-http.md`). Read it before changing anything under `src/mcp/`.

## Standards

Everything this template requires is in this file and in `.ai/` (standards, decisions and validation rules). Nothing outside the repository is needed.

## Priority Hierarchy (P0 > P1 > P2 > P3)

When standards conflict, the higher priority wins:

- P0 (Critical): Security (auth, token handling, caller isolation), Type safety
- P1 (High): SOLID principles, DRY
- P2 (Medium): Performance (measure first, then optimize)
- P3 (Low): Code brevity

## MCP Rules (spec 2026-07-28)

### Protocol

- Target spec 2026-07-28 and SDK `@modelcontextprotocol/server` 2.x. A spec revision change or an SDK major upgrade requires a new or amended ADR before it lands. A test fails on any other SDK major.
- Use the SDK for the protocol. Do not hand-write JSON-RPC parsing, header checks (`MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`) or error codes. The SDK already enforces them.
- One endpoint: `POST /mcp`. No GET stream, no DELETE, no second MCP route.
- Stateless. No in-memory state between requests, and no request may depend on an earlier one. Cross-request state is either an explicit high-entropy handle bound to the caller, or a signed `requestState`. Any instance must be able to serve any request.
- Origin and Host checks stay attached to `/mcp`. Allowed values come from config. Never allow `*`.
- Caching: list and read results carry `ttlMs` and `cacheScope`. Use `"private"` when the result depends on the caller (tools filtered by scope, user data). Use `"public"` only when every caller gets the same result.
- Never implement: `initialize` or session ids, stdio, sampling, roots, the logging RPC, dynamic client registration, HTTP+SSE, SSE resumability. Server-to-client input goes only through MRTR.

### Tools

- Contract: every tool has a title, a description, a Zod input schema and an `outputSchema`, and returns `structuredContent` plus a text block with the same data.
- Names are `<domain>.<verb>` (`widgets.get`, `widgets.delete`). Register tools in a fixed order. Never build the list from an unordered source.
- The description is written for the model: what the tool does, when to use it, and what it does not do. No marketing words, and no instructions to the model beyond how to use this tool.
- Input schemas are strict: max lengths on strings, bounds on numbers, max items on arrays, no free-form objects. No identity fields (see Auth).
- Annotations match behaviour: `readOnlyHint` on tools that change nothing, `destructiveHint` on tools that delete or overwrite, `idempotentHint` only when a repeat call has no extra effect.
- Annotations are hints for the client. They never replace the server-side scope and ownership checks.
- A destructive tool confirms through MRTR before it acts. The first call changes nothing.
- Results: business failures return `isError: true` with a safe message the model can act on. Input validation failures are tool results with `isError: true`, so the model can correct its arguments. Only an unknown tool, a malformed request and server errors are JSON-RPC errors. Never return stack traces, SQL, upstream bodies or internal ids the caller did not supply.
- Large results are paginated or truncated with an explicit marker. Never return an unbounded list.
- A tool is thin: validate, call a service, map the result. Business logic lives in the service layer.

### Auth

- Caller identity comes only from the verified access token (the auth context the SDK passes to the handler: subject, scopes, client id). Tools read the user from there and nowhere else.
- No tool accepts a userId, accountId, email or any other identity field as an argument, and no tool reads identity from request `_meta`. A model can be prompt-injected into filling any argument, and a client can put anything in `_meta`, so neither can prove who the user is.
- Data a tool reads or changes is scoped to the caller from the token. An argument may narrow that scope (a widget id) but never widen it to another user.
- Every tool declares its required scopes, named `<domain>:read` or `<domain>:write`. The only scope hierarchy is `<domain>:write` implies `<domain>:read` in the same domain (ADR-MCP-0010 A1). Scope is enforced first at dispatch (`src/mcp/auth/dispatch-scope.ts`, default deny): a request reaches the application server only when its tool, resource URI, completion reference or prompt has an entry in `TOOL_SCOPES` / `RESOURCE_SCOPES` / `PROMPT_SCOPES` (`src/mcp/tools/tool-scopes.ts`) whose scopes the token holds, or its method is a listed protocol method. A listed target without the scopes gets `403 insufficient_scope`; anything unlisted is answered by an empty SDK server as unknown. Add the entry with the tool, or it is unreachable. Template completion callbacks are refused (the SDK gives them no caller). As defense in depth, register only through `ScopedRegistrar` (`src/mcp/scope-registration.ts`), never pass a `scopeChallenge`, and never call `registerTool`/`registerResource`/`registerPrompt` on the server (ESLint enforces it); `McpServerFactory.create` fails, and so startup, when the registered set disagrees with the maps. An entry outside `^[a-z][a-z0-9_-]{0,63}:(read|write)$` fails startup; token scopes outside the grammar are ignored. Never add umbrella scopes.
- Never disable the audience check. The `typ: at+jwt` check is off only through a recorded exception bound to one issuer (ADR-MCP-0009 A1).
- When `AUTH_TENANT_CLAIM` is set, the tenant comes only from the token, like the user; no tool argument names a tenant or organization.
- Upstream clients take the caller as a `VerifiedCaller` from the auth context, never built from arguments, and send it with the server's own credential. Only the auth module builds one; check it with `is_verified_caller`, never with `instanceof` or a field test.
- Owner-scoped data, rate limits and `requestState` binding use the caller's `owner_key` (`<principal_kind>:<subject>`), never the bare subject, so a user token and a client (machine) token with the same subject string stay apart. `principal_kind` comes from the same rule as the `actor_type` log field (ADR-MCP-0010 A1).
- Never forward the caller's token to an upstream API.

### Upstream APIs

- Each external API has one client class under `src/upstream/<name>/`. Tools and services call the client. The client sends every request through the shared `UpstreamHttpClient` (`src/upstream/upstream-http.client.ts`), the one file where the global `fetch` is allowed (see Logging).
- The client uses its own credentials from config (a secret per environment). If an upstream must act as the user, that needs its own consent flow and its own ADR (confused-deputy risk).
- Base URLs come from config and are fixed. No caller-supplied URL, host or path segment reaches a request (SSRF).
- Every call has a timeout. Retry only idempotent calls, with backoff and jitter, and honour `429 Retry-After`. Never retry a write that may have succeeded.
- Validate every upstream response with a Zod schema before use. A response that fails validation is an upstream error, not a crash.
- Upstream text is untrusted data. Return it in `structuredContent`. Never place it in a tool description or an instruction to the model (prompt injection).
- Map upstream failures to a safe tool error. Log status and duration, never the request or response body.
- Tests stub the client at its boundary with fixtures copied from real responses, plus one contract test per client that parses a recorded real payload.

### Database

- Provider is Supabase Postgres. `DATABASE_URL` is the pooled connection used at runtime. `DIRECT_DATABASE_URL` is the direct connection used only by migrations.
- Each server uses its own schema (`?schema=<service>`) with two roles: `<service>_owner` runs migrations, `<service>_app` runs the server. The app role has no DDL rights.
- Tools call services, services call repositories, and only repositories use Prisma, with one exception below (ADR-MCP-0003 Amendment A1). A repository extends `BaseRepository` and reaches the client only inside `logged_db_call` (see Logging).
- Known database calls with no call.start/call.end lines: the readiness ping, `PrismaHealthCheck.ping()` in `src/prisma/prisma-health.check.ts` (orchestrators poll readiness every few seconds, and one pair per ping would flood the call logs), and `PrismaService`'s `$connect`/`$disconnect` at startup and shutdown in `src/prisma/prisma.service.ts`. The health controller injects `PrismaHealthCheck` and never imports `PrismaService`. ADR-MCP-0011 lists these in MCP-NFR-OBS-0003 and Known Residual Risks.
- Every query that reads or writes user data is scoped to the caller from the token (see Auth). A widget id from the arguments narrows the query, it never replaces the caller filter.
- Multiple writes run in one transaction. Parameterized queries only; no string building in `$queryRaw`.
- Lists paginate in the query (`take`/`cursor`), never in memory. No N+1 loops.
- Connection pool size and query timeout come from config per environment, sized to the real database limit.
- Schema changes go through Prisma migrations, never manual SQL on a live database. Extensions are created by an admin bootstrap before the first migration that uses them.

### Tests

- Drive tools through a real SDK client against the handler in memory (`StreamableHTTPClientTransport` with the handler's `fetch`). Do not call tool functions directly and do not mock the SDK.
- Every tool has at least: a success case that checks `structuredContent` against its `outputSchema`; an input validation failure; a missing or invalid token (401) and a missing scope (403); a caller-isolation case where caller B cannot read or change caller A's data; and a business failure that returns `isError` with a safe message.
- A destructive tool also tests the MRTR round trip: the first call changes nothing, a tampered or expired `requestState` is rejected, and the retry works when each round uses a freshly built handler.
- Tag every test that proves a requirement with its ID in the name, for example `it('rejects a disallowed Origin [MCP-NFR-SEC-0001]')`.
- A test that guards a defence must be shown to fail: remove the mechanism, watch the tagged test go red, restore it. Record this in the PR.
- Mocks never do more than the real thing. A stub's defaults and branches match the component it replaces.
- Repository tests run against Supabase's Postgres image in CI and locally, with migrations applied as the owner role and queries run as the app role. Services and tools may use mocked repositories. Do not mock Prisma or `PrismaService` in repository tests.
- Upstream clients are stubbed at their boundary with recorded real payloads (see Upstream APIs).
- Keep the 100% coverage gate. Coverage does not replace the cases above.
- CI runs the MCP conformance suite for 2026-07-28 against the real chassis (`test/conformance/fixture-server.ts`, run with ts-node, never built), with the suite's reference fixtures registered alongside the template's own tools, through an auth proxy (`scripts/conformance-auth-proxy.mjs`) that attaches a bearer token the CLI itself cannot send. The job is required (ADR-MCP-0001 Amendment A3).

### Logging

- Calls to another system go through the shared call logger (`src/common/observability/call-logger.ts`): upstream HTTP through `UpstreamHttpClient.send`, database queries through a repository's `logged_db_call`. Never a bespoke log line per call site. The gates below block the forms listed in `CALL_LOGGING_BANS` (`eslint.config.mjs`) and the architecture scan, and nothing more; a form not on the list is caught in review. The known calls that log no call lines are the readiness ping and `$connect`/`$disconnect` (see Database) and jose's JWKS fetch in `jwks-token.verifier.ts`.
- Database gate: `BaseRepository` (`src/common/observability/base.repository.ts`) keeps the Prisma client in an ES private field (`#prisma`) and exposes only `logged_db_call(operation, (db) => ...)`, which runs the callback inside the call logger. A subclass that writes `this.prisma` or `this.#prisma` fails `tsc`. `PrismaHealthCheck` holds the client the same way and exposes only `ping()`. `eslint.config.mjs` blocks these listed forms: importing a listed database client or driver (`@prisma/*`, `.prisma/*`, `pg`, `pg-pool`, `pg-*`, `postgres`) outside `src/prisma/prisma.service.ts` (type-only imports are allowed); importing `PrismaService` outside that file, `prisma.module.ts`, `prisma-health.check.ts` and `BaseRepository`; importing `src/prisma/` by index or barrel; re-exporting `PrismaService` anywhere, including through an aliased or namespace import, a default export or a `const`; and a class declaration or class expression in a `*.repository.ts` file that does not extend `BaseRepository`.
- HTTP gate: `UpstreamHttpClient` (`src/upstream/upstream-http.client.ts`) holds the raw call in the ES private method `#fetch`, which no other class, subclass included, can name, and `send()` runs each attempt inside `with_call_logging`. Tests pass a stub transport to the constructor; passing one when the config or `process.env.NODE_ENV` says production fails construction. The global `fetch` is allowed in that file only. `eslint.config.mjs` bans, in every `src/` file, the forms listed in `CALL_LOGGING_BANS`: the globals (`fetch` outside that file, `globalThis`, `window`, `self`, `global`, `WebSocket`, `EventSource`); the properties (`globalThis.fetch` and similar, `process.getBuiltinModule`, `process.mainModule`, `module.require`, `module.parent`, `module.constructor`, `require.main`, `require.call`/`apply`/`bind`); the network modules and loaders (`http`, `https`, `http2`, `net`, `tls`, `dgram`, `dns`, `module`, `vm`, `worker_threads`, bare and `node:`, and the `_http_*`/`_tls_*` internal aliases); the libraries (`undici`, `axios`, `got`, `node-fetch`, `ky`, `eventsource`, `@modelcontextprotocol/client`); the named imports `createFetchWithInit` from `@modelcontextprotocol/server` and jose's `createRemoteJWKSet` outside `src/mcp/auth/jwks-token.verifier.ts`, including through `import()` of those modules or their default export; and `eval` and `new Function`. Type-only imports are allowed. `test/ci/architecture-gates.spec.ts` parses `src/` and fails on a `fetch` value reference outside `#fetch`, or a `#fetch` reference that is not a direct call inside a `with_call_logging` callback.
- The listed import forms are covered: static `import`, `export ... from`, `import x = require()`, `require()` and `import()`, with a computed `import()` banned outright. They apply to `.ts`, `.tsx`, `.mts` and `.cts` files, and production source may not import a `*.spec.*` or `*.test.*` file. `test/ci/lint-gates.spec.ts` runs the ESLint class and the TypeScript compiler over `test/fixtures/lint-gates/` and fails when a gate stops firing or starts firing on compliant code. It also reads `CALL_LOGGING_BANS` from `eslint.config.mjs` and fails unless a fixture names and proves every entry and every claimed form has a fixture flagged by that form's own selector (`forms` tags, matched against the `[form: ...]` tag in the selector message), so a new ban needs a list entry, a fixture and a manifest entry (`test/ci/support/lint-gate-fixtures.ts`) with a `covers` tag.
- Outside the gates, and caught in review: any module loading or network access by a form not on the list, such as a value followed through a variable or a computed key, reflection (`Reflect.get(process, 'getBuiltinModule')`), constructor tricks (`(() => 0).constructor('return this')`), an installed client package not on the list, and a repository that copies the client out of a `logged_db_call` callback. Spec and test files are outside the gates too. ADR-MCP-0011 lists these, and the known unlogged calls by file, under Known Residual Risks.
- An exception in app code inside a callback the SDK calls is logged by the app-callback guard (`src/mcp/observability/app-fault.ts`) when it is thrown: one `failure` at `error`, then a generic `AppFaultError` is rethrown so the caller never sees the exception text. The guard covers the server factory and everything registered through the server's `registerTool`, `registerResource`, `registerPrompt` and `server.setNotificationHandler` (handlers, ResourceTemplate callbacks, scope challenge resolvers). A new kind of SDK callback must go through one of those, or through `guard_app_callback`, and must be added to the wiring test in `sdk-error-origin.e2e.spec.ts`. Every other error the SDK reports (`sdk-error.ts`) is logged once, at once, at `warn`, as `mcp.client_rejection` or `mcp.sdk_error`; an SDK-internal fault therefore logs at `warn` (ADR-MCP-0011 Known Residual Risks). The requestState verify hook logs a codec rejection at `warn` and its own fault as a `failure`.
- Every unexpected exception logs exactly one `failure` event at `error`, through `log_failure` (`src/common/observability/failure-logger.ts`). This covers the global exception filter (`all-exceptions.filter.ts`), the MCP SDK's own `onerror` hook (`handle_sdk_error` in `mcp.module.ts`), a tool's error path, and any catch that converts an unexpected error into an `isError` result. Never a second, ad hoc log call for the same fault, the exception filter used to also call the plain NestJS `Logger` for the same 5xx; that duplicate is gone.
- A tool handler that lets an unexpected exception escape is still caught: `install_tool_error_wrapper` (`src/common/observability/tool-error-wrapper.ts`), installed once in `mcp-server.factory.ts` before any tool registers, rethrows a known `AppError` unchanged and maps anything else to one generic `isError` result plus a `failure` line. It also validates a successful result's `structuredContent` against the tool's own `outputSchema` before returning, an output-schema mismatch is caught and logged here too, so the SDK's own later `validateToolOutput` check never sees an invalid output and never leaks its raw validation message. Never add a per-tool try/catch to reproduce this; the wrapper is the backstop.
- Never log tool arguments, tool results, request or response bodies, SQL, query parameters, or credentials. pino-http binds the request to every line, so its `req` serializer (`src/common/observability/log-request-fields.ts`) keeps only the method, the path without its query, and the allowlisted headers `user-agent`, `mcp-method`, `mcp-name` and `mcp-protocol-version`, each bounded, and the response's real status code; `mcp_name` and `mcp_method` are bounded wherever they are logged, and an auth-failure line carries the path without its query and no client IP; add a header there only after checking it can never carry a secret. A call's `operation` is a fixed name, never a filled-in value: a path template (`GET /lookup`), or for the database `<prefix>.<method name>` exactly as the repository method is named (`widgets.find_by_id_for_owner`), with `target` always `db`.
- One trace id per request, always a W3C 32-hex id (from `traceparent`, else a W3C-shaped `x-request-id`, else new), sent upstream in `traceparent` on every attempt. Any other `x-request-id` of at most 128 printable ASCII characters is logged as `request_id` on the request's lines (MCP-NFR-OBS-0005), never as the trace id; one that became the trace id is not logged twice. A `traceparent` must be valid per W3C (no version `ff`, no all-zero ids). The trace id is resolved once, at the start (`mcp.module.ts`'s first `onRequest` hook), then read from request-scoped context (`src/common/observability/trace-context.ts`) by everything else that logs (a call logger, a failure line, an upstream `traceparent` header). Never resolve it a second time.
- Levels follow ADR-MCP-0011 Amendment A1: a call that crosses to another system logs at `info` or above in every environment, production included, because `debug` captures only once someone enables it. `call.start` is `info` (`CALL_START_LEVEL` in `call-logger.ts`, the one line to change); `call.end` is `info` for `ok`, `warn` for `rate_limited` while a retry may follow, `error` for `rate_limited` on the final attempt (`finalAttempt`) and for everything else; a `failure` line is always `error`. `debug` is for steps inside the service that do not cross to another system.
- Field names follow the ADR-MCP-0011 Decision: every line has `timestamp` (ISO 8601) and `message`, not pino's `time` and `msg` (`app.module.ts`), and the call, failure and `mcp.request` lines carry `event`.
- Read ADR-MCP-0011 (`.ai/decisions/adr-mcp-0011-structured-logging-mcp.md`), especially Amendment A1, before changing any of this.

## Red Flags (Never Generate)

- A tool argument or `_meta` field used as caller identity
- The caller's MCP token sent to an upstream API
- `cacheScope: "public"` on a result that depends on the caller
- In-memory state that a later request depends on
- `fetch()` or a caller-supplied URL inside a tool or service
- A destructive tool that acts on the first call without MRTR confirmation
- Prisma operations outside transactions (when multiple writes)
- `reduce()` without initial value
- Generic `Error` class instead of specific error types
- N+1 query patterns
- Missing return type annotations on public functions
- Floating promises (unhandled async)
- SQL or command injection (string concatenation in queries)
- Missing authentication or authorization checks on a tool or route
- Hardcoded secrets or credentials in code
- Missing rate limiting on `/mcp` or other public routes

## Key Standards

| Category      | File                                                    | When to Use                |
| ------------- | ------------------------------------------------------- | -------------------------- |
| TypeScript    | `.ai/standards/typescript/style.md`                     | Writing TypeScript         |
| Errors        | `.ai/standards/errors.md`                               | Error handling             |
| Testing       | `.ai/standards/testing-mocks.md`                        | Writing tests              |
| Git           | `.ai/standards/git-workflow.md`                         | Branches, commits and PRs  |
| ADRs          | `.ai/decisions/README.md`                               | Creating or updating ADRs  |

## Library Standards

| Library    | File                                                        | When to Use                            |
| ---------- | ----------------------------------------------------------- | -------------------------------------- |
| MCP SDK    | `.ai/decisions/adr-mcp-0001-stateless-mcp-server-streamable-http.md` | Anything under `src/mcp/`              |
| Jest       | `.ai/standards/testing-mocks.md`                            | Writing tests (Jest 30.x with ts-jest) |
| Prisma     | `.ai/standards/libraries/prisma.md`                         | Database operations                    |
| Zod        | `.ai/standards/libraries/zod.md`                            | Schema validation                      |

## Security Standards (P0 Priority)

| Standard | Source | When to Use |
| --- | --- | --- |
| MCP threats | `.ai/decisions/adr-mcp-0013-mcp-threat-coverage-and-scanning.md` | Any tool, upstream client or CI security change |
| Auth | `.ai/decisions/adr-mcp-0009-stateless-jwt-resource-server.md`, `.ai/decisions/adr-mcp-0010-caller-identity-and-scopes.md` | Tokens, scopes, caller isolation |
| OWASP | [OWASP Top 10](https://owasp.org/Top10/), [OWASP MCP Top 10](https://owasp.org/www-project-mcp-top-10/) | Security vulnerability checks |

### Security Checklist (Every Tool)

- [ ] Required scopes declared
- [ ] No identity in the input schema; the caller comes from the token
- [ ] Queries and upstream calls scoped to the caller
- [ ] Input validated with a strict Zod schema
- [ ] Rate limiting applies
- [ ] No sensitive data in results or errors
- [ ] Destructive actions confirm through MRTR

## Validation Rules

Machine-readable patterns in `.ai/validation/rules.yml` define what to check during code generation.

## ADRs

- Template ADRs: `.ai/decisions/`, template-specific choices. ADR-MCP-0001 is the MCP founding decision. ADR-MCP-0002 to ADR-MCP-0008 are the chassis decisions carried from the service template. Authn (ADR-MCP-0009), authz (ADR-MCP-0010), observability (ADR-MCP-0011), persistence (ADR-MCP-0012) and security (ADR-MCP-0013) round out the set.
- New ADRs follow the shape of ADR-MCP-0009 to ADR-MCP-0013, with a `## Requirements` block. Requirement IDs use the `MCP` prefix (`MCP-FR-0001`, `MCP-NFR-SEC-0001`).

### ADR Compliance (Mandatory)

Check ADRs before any architectural change. If a proposed change contradicts an existing ADR:

1. STOP: do not proceed with the change.
2. NOTIFY: tell the user the change conflicts with ADR-XXXX.
3. ASK: request explicit approval to either change the approach to comply, or amend or supersede the ADR with a justification.

## Documentation Updates (Mandatory)

Keep documentation in sync with code changes, in the same PR:

1. Review the documentation the change affects: README, ADRs, inline comments.
2. Update it in the same change. Do not defer it.
3. Check that examples and references are still correct.
4. Document new tools, config variables and decisions.

Common documentation touchpoints:

- README.md: setup, configuration and the tool catalog (name, scopes, annotations, one-line purpose for every tool)
- ADRs (`.ai/decisions/`): decisions and their rationale
- `.env.example`: every config variable with a safe example value
- Code comments: complex logic and non-obvious decisions
- Conventional commit messages: semantic-release turns them into the GitHub Release notes

Outdated documentation is worse than no documentation.

## Conventions

- Files: kebab-case (`widgets-get.tool.ts`)
- Constants: UPPER_SNAKE_CASE
- Tools: `<domain>.<verb>`, one tool per file under `src/mcp/tools/`
- Commits: conventional commits format

### Functions and Variables

- Domain layer (services, repositories, domain models): snake_case (`calculate_total`, `user_id`)
- Framework layer (tool handlers, controllers, hooks, route handlers): camelCase (`getWidget`, `handleRequest`)
- Boundary rule: snake_case stops at the framework boundary

## Key Principles

1. Default to safety: more validations, more transactions, explicit error handling.
2. Fail explicitly: descriptive errors with context, never silent failures.
3. One pattern at a time: do not combine patterns without a reason.
4. Measure before optimizing: no premature optimization.

## Creating New Projects (Mandatory)

Use GitHub's template feature when creating a server from this template:

```bash
# Correct: uses the GitHub template feature
gh repo create <owner>/<server-name> --template hpartidas/mcp-server-template-typescript --private --clone

# Wrong: cloning loses template attribution and carries git history
git clone hpartidas/mcp-server-template-typescript <server-name>  # DON'T DO THIS
```

This is a template repository. Projects created from it inherit `.ai/` content.

## Git Workflow (Mandatory)

Never commit directly to main. All changes go through a branch and a PR:

1. Create a branch with an allowed prefix: `feature/`, `fix/`, `docs/`, `refactor/`, `chore/`, `test/`, `ci/`, `perf/` or `hotfix/`.
2. Commit to the branch.
3. Push and create a PR: `gh pr create`.
4. Merge after approval: `gh pr merge --squash --delete-branch`.

No exceptions, even for small changes.
