---
title: Structured logging for MCP requests
status: Proposed
type: decision
date: 2026-09
domain: observability
amendments:
  - { id: A1, date: 2026-09, summary: Start and end lines for every call to another system, failure events, one trace id per request }
  - { id: A2, date: 2026-09, summary: The machine rule compares sub with client_id and with azp, and also sets the caller principal kind }
owners:
  - hpartidas
---

# ADR-MCP-0011 [Observability]: Structured logging for MCP requests

## Context

ADR-MCP-0008, carried from the service template, set up pino JSON logging with a per-instance request id and redaction of the `Authorization` and `Cookie` headers. It also covers rate limiting, a second domain. This ADR takes over logging, and ADR-MCP-0008 is narrowed to rate limiting by amendment A1.

An MCP server needs more than request logging. One HTTP request is one JSON-RPC call, so the useful record is the MCP method, the tool name and the outcome, not only the path and status. Tool arguments and results are filled by a model and can contain user data, so they must not be logged. The MCP logging RPC (`logging/setLevel`, `notifications/message`) is deprecated in revision 2026-07-28, and the spec says to log through the platform instead.

Any backend service also needs logs that are structured, correlated and shipped: base fields, a validated and propagated `trace_id`, canonical principal fields, fail-closed redaction, and shipping to a log backend with errors in an error tracker.

## Decision

Every log line is one pino JSON object with fixed base fields, a validated `trace_id`, and the caller's canonical principal fields, and every MCP request produces exactly one summary line that never contains arguments, results, tokens or `requestState`.

Base fields on every line: `timestamp`, `level`, `message`, `service`, `environment`, `release`, `trace_id`. `service`, `environment` and `release` come from config.

`trace_id` comes from the incoming W3C `traceparent` header when present and valid (the 32-hex trace id), else from `x-request-id` when it is itself a W3C trace id (32 lowercase hex, not all zero), else a new random W3C trace id (amended by A1; the first version also took any `x-request-id` matching `^[A-Za-z0-9-]{8,64}$`, which cannot travel in `traceparent`). Invalid values are dropped, never logged raw. The upstream client sends `traceparent` with the same trace id on every outbound call. A caller's `x-request-id` that is not used as the trace id is still kept when it is at most 128 characters of printable ASCII (0x21 to 0x7E, so no spaces and no control characters): it is logged as a separate `request_id` field on the request's `mcp.request`, `call.start`, `call.end` and `failure` lines, so a caller can find our lines by its own id (A1, MCP-NFR-OBS-0005). An `x-request-id` that became the trace id is not logged again as `request_id`, and one outside that shape is dropped. A `traceparent` is valid per W3C Trace Context: version `ff`, an all-zero trace-id or parent-id, and extra fields on version `00` are invalid; a later version is read by its first four fields.

Principal fields, set after ADR-MCP-0009 verification: `actor_id` and `auth_id` from the token `sub`, `actor_type` set to `machine` when the token has no user (no `sub`, or `sub` equal to `client_id`, or `sub` equal to `azp`; amendment A1) and `user` otherwise. Before verification, or on `401`, they are absent.

One summary line per MCP request, event `mcp.request`, with `mcp_method`, `mcp_name` (tool, resource or prompt name when present), `outcome` (`ok`, `input_required`, `is_error`, or `jsonrpc_error`), `jsonrpc_code` when set, `http_status` and `duration_ms`. Every call to another system produces a `call.start` line before it and a `call.end` line after it (amendment A1; this replaces the earlier single `upstream.call` line). No line contains tool arguments, tool results, `inputResponses`, `requestState`, request or response bodies, or any header except an allowlist (`user-agent`, `mcp-method`, `mcp-name`, `mcp-protocol-version`).

Levels: `error` only for genuine faults (unhandled exceptions, calls to other systems that fail after retries, database errors). `warn` for expected rejections: `401`, `403`, Origin rejections, `requestState` failures and rate-limit hits. `info` for the summary lines. `debug` locally only. An expected rejection is never logged at `error`, because `error` feeds alerts.

Redaction is fail-closed. pino `redact` removes `req.headers.authorization`, `req.headers.cookie`, and any key named `token`, `access_token`, `password`, `secret`, `requestState`, `inputResponses`, `apiKey`, `api_key` or `x-api-key` at any depth, and a CI test sends a known secret through every path and fails if it appears in captured output.

The template writes to stdout. Shipping to a log backend and an error tracker is the deployment's job, and so are monitors and alerts; the template ships neither (see Open Questions).

## Requirements

```yaml
non_functional_requirements:
  - id: MCP-NFR-OBS-0001
    kind: nfr
    category: observability
    title: One summary line per MCP request
    rationale: Operators need the MCP method, tool and outcome for every call to debug and to alert on error rates.
    statement: Every request to /mcp MUST produce exactly one mcp.request log line with trace_id, mcp_method, outcome, http_status and duration_ms, and mcp_name when the method names a tool, resource or prompt.
    failure_modes:
      - threat: A failed tool call leaves no record, so an error spike is invisible
        invalidation: Call a tool that returns isError; captured logs must contain one mcp.request line with outcome is_error.
        verified_by: integration-test
      - threat: A rejected request (401, 403, 405) is not logged, hiding attacks
        invalidation: Send an unauthenticated call and a GET; each must produce one mcp.request line at warn.
        verified_by: integration-test
    acceptance:
      - Exactly one mcp.request line per request, for success and every failure class.
    requires_verification: [integration-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [observability]
    status: proposed
    scope: repo
    local_only: true
    justification: MCP-specific request record; generic request logging covers base fields but not the MCP method and outcome.

  - id: MCP-NFR-SEC-0010
    kind: nfr
    category: security
    title: No tool data or credentials in logs
    rationale: Tool arguments and results can hold user data, and tokens or requestState in logs let anyone with log access act as the user.
    statement: No log line MAY contain tool arguments, tool results, inputResponses, requestState, request or response bodies, access tokens, or headers outside the allowlist.
    failure_modes:
      - threat: A tool argument containing personal data is written to logs
        invalidation: Call a tool with a unique marker string in an argument; the marker must not appear in captured logs.
        verified_by: ci-gate
      - threat: A token or requestState is logged on an error path
        invalidation: Force an error during an MRTR retry with a known token and requestState; neither string may appear in captured logs.
        verified_by: ci-gate
    acceptance:
      - Marker strings placed in arguments, results, tokens and requestState never appear in captured log output.
    requires_verification: [ci-gate]
    applies_to:
      kinds: [backend-service]
      capabilities: [observability]
    status: proposed
    scope: repo
    local_only: true
    justification: Tightens generic log redaction for MCP, where model-filled arguments are a new channel for user data.

  - id: MCP-NFR-OBS-0002
    kind: nfr
    category: observability
    title: Expected rejections never log at error
    rationale: error feeds alerts; logging expected rejections at error causes false alerts and hides real spikes.
    statement: "401, 403, Origin, requestState and rate-limit rejections, and every error the MCP SDK reports through its error hooks that is not an app fault the guard already logged, MUST log at warn, and error MUST be reserved for genuine faults in the app's own code."
    failure_modes:
      - threat: Every unauthenticated probe fires an error-level alert
        invalidation: Send an unauthenticated request; the captured line must be level warn, not error.
        verified_by: integration-test
      - threat: A genuine fault is logged at warn and never alerts
        invalidation: Make the repository throw an unexpected exception during a tool call; the captured line must be level error.
        verified_by: integration-test
    acceptance:
      - Each rejection class logs at warn; an unexpected exception logs at error.
    requires_verification: [integration-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [observability]
    status: proposed
    scope: repo
    local_only: true
    justification: Level discipline for alerting, so alerts fire on real faults, not on expected client errors.

  - id: MCP-NFR-OBS-0003
    kind: nfr
    category: observability
    title: Start and end lines for every call to another system
    rationale: A call that hangs or a process that dies mid-call leaves no trace unless the start of the call was logged; the end line carries the outcome and duration.
    statement: Every call to another system (an HTTP API or the database) that the server's own code makes through UpstreamHttpClient.send or BaseRepository.logged_db_call MUST log one call.start line before it and one call.end line after it, at info or above in every environment, both carrying the same call_id, target, operation, attempt and trace_id, and the end line carrying outcome and duration_ms. The lint gates block the forms listed in CALL_LOGGING_BANS (eslint.config.mjs) for making a call any other way. The known calls made another way, which log no call lines, are the readiness ping (src/prisma/prisma-health.check.ts), PrismaService $connect and $disconnect at startup and shutdown (src/prisma/prisma.service.ts), and jose's JWKS fetch (src/mcp/auth/jwks-token.verifier.ts).
    failure_modes:
      - threat: A call that never returns leaves no record
        invalidation: Make a stubbed upstream hang past its timeout; captured logs must contain the call.start line, written before the timeout fires (its timestamp precedes call.end's by about the timeout), and a call.end line with outcome timeout (test/mcp/call-logging.e2e.spec.ts, the real app with only the network function stubbed).
        verified_by: integration-test
      - threat: A database query runs without any log line
        invalidation: Run a repository method against the test database; captured logs must contain one call.start and one call.end with target db and the repository method as operation.
        verified_by: integration-test
      - threat: A retry is merged into one line, hiding the first failure
        invalidation: Make the upstream answer 429 then 200; captured logs must contain two start and end pairs, attempt 1 and attempt 2, each with its own call_id.
        verified_by: unit-test
    acceptance:
      - Every call made through UpstreamHttpClient.send or logged_db_call produces exactly one call.start and one call.end line with the same call_id, and call.start is written at info in every environment, production included.
      - call.end carries outcome, duration_ms and, for HTTP calls, status.
    requires_verification: [integration-test, unit-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [observability]
    status: proposed
    scope: repo
    local_only: true
    justification: Owner requirement (2026-09-30) that every call to another system is logged before and after.

  - id: MCP-NFR-OBS-0004
    kind: nfr
    category: observability
    title: Every failure is logged once at error, with one trace id per request
    rationale: A failure that is only returned to the caller, or logged under a different trace id, cannot be found or connected to its request.
    statement: "Every unexpected exception in the app's own code, including in any callback the app hands the MCP SDK, MUST produce one failure line at error with the error class and a safe message, logged when it is thrown, and every line produced while serving one request MUST carry the same trace_id as that request's mcp.request line. A fault inside the SDK itself is reported through the SDK's error hooks and logs at warn (Known Residual Risks)."
    failure_modes:
      - threat: An unexpected exception inside a tool is swallowed into an isError result with no log line
        invalidation: Make a service throw an unexpected error during a tool call; captured logs must contain one failure line at error with the error class.
        verified_by: integration-test
      - threat: Lines from one request carry different trace ids when the client sent no trace header
        invalidation: Send a tool call without traceparent or x-request-id that makes one upstream call; the mcp.request, call.start and call.end lines must share one trace_id.
        verified_by: integration-test
    acceptance:
      - One failure line per unexpected exception, never a stack trace built from user input, never a request body.
      - All lines of one request share one trace_id.
    requires_verification: [integration-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [observability]
    status: proposed
    scope: repo
    local_only: true
    justification: Closes the known residual recorded in this ADR's upstream.call review (uncorrelated trace ids without a trace header).

  - id: MCP-NFR-OBS-0005
    kind: nfr
    category: observability
    title: A caller's own request id is logged, bounded, beside the trace id
    rationale: A caller that sends its own x-request-id must find our lines by it, and the value is caller-controlled text on every line of the request, so its shape must be bounded.
    statement: When a request carries an x-request-id that was not used as the trace id and is at most 128 characters of printable ASCII (0x21 to 0x7E), the request's mcp.request, call.start, call.end and failure lines MUST carry it as request_id; any other x-request-id MUST NOT appear on any line.
    failure_modes:
      - threat: A caller's id is dropped, so the caller cannot find the request in our logs
        invalidation: Send a tool call with x-request-id caller-order-42 that makes one upstream call; the mcp.request, call.start and call.end lines must carry request_id caller-order-42 and a W3C trace_id.
        verified_by: integration-test
      - threat: Caller text breaks or forges a log line through request_id
        invalidation: Send x-request-id values with a space, a newline, non-ASCII, or 129 characters; none may be kept as request_id.
        verified_by: unit-test
    acceptance:
      - request_id appears on the four line types when the header is safe and not the trace id, and on no line otherwise.
    requires_verification: [integration-test, unit-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [observability]
    status: proposed
    scope: repo
    local_only: true
    justification: Added by Amendment A1 when trace ids became W3C-only, so a caller's non-W3C request id is kept instead of dropped.

```

## Failure Modes Prevented

The authoritative threats are the `failure_modes` entries in Requirements.

| Threat | Mechanism | How a reviewer could try to invalidate |
|---|---|---|
| A failed or rejected call leaves no record | MCP-NFR-OBS-0001 | Count mcp.request lines per request class |
| User data, tokens or requestState in logs | MCP-NFR-SEC-0010 | Search captured logs for planted marker strings |
| False alerts from expected rejections | MCP-NFR-OBS-0002 | Check the level of a 401 line and of a real fault |
| A hung or silent call to another system | MCP-NFR-OBS-0003 | Hang an upstream past its timeout; count start and end lines |
| A failure with no log line, or on another trace id | MCP-NFR-OBS-0004 | Throw inside a tool; call without a trace header and compare trace ids |

## Verification Plan

Tests capture pino output in memory and assert on the parsed JSON, tagged with the requirement IDs above. Production verification (log queries, error-rate alerts) belongs to each deployment and is listed as a residual.

## Amendment A1 (2026-09): calls to other systems and failures

**Date:** 2026-09. Requested by the owner on 2026-09-30.

The original Decision logged one `upstream.call` line after each HTTP attempt, nothing before a call, nothing for the database, and no general rule for failures. This amendment replaces the `upstream.call` line with a pair of lines for every call to another system, adds a failure event, and fixes trace id correlation.

**Call lines.** Every call from the server to another system logs two lines. "Another system" is any HTTP API or the database.

```
{ event: "call.start", target, operation, call_id, attempt, trace_id, ...base, ...principal }
{ event: "call.end",   target, operation, call_id, attempt, trace_id,
  outcome, status?, duration_ms, error_category?, ...base, ...principal }
```

- `target`: `upstream-api`, `db`, or the name of any other upstream client.
- `operation`: the HTTP method and path template (`GET /v1/items`), never the filled-in path or query values; for the database, `<prefix>.<repository method name>` exactly as the method is named in code (`widgets.find_by_id_for_owner`), never SQL or parameters. `target` for the database is always `db`.
- `call_id`: a random id that pairs the two lines. A retry is a new pair with `attempt` increased by one.
- `outcome`: `ok`, `error`, `timeout`, `rate_limited` or `invalid_response`. `status` is the HTTP status when there is one. `error_category` names the failure class without detail from the other system.
- Levels: `call.start` at `info` in every environment, production included (`CALL_START_LEVEL` in `call-logger.ts`); `call.end` at `info` when the outcome is `ok`, `warn` for an expected rejection while a retry may still follow (`429` on an attempt that is not the last, a `401` that triggers re-authentication), and `error` for a failure after retries (including a `429` on the final attempt), a timeout, an invalid response or a database error. The last attempt is marked by `finalAttempt` on the call descriptor; a descriptor without it counts as final. This follows both the `error` rule for a failure after retries and the owner's `info` floor: a final `429` is logged above `info`, at the level of a failure.
- Why `info` everywhere (owner decision, 2026-09-30): logging is precautionary, and `debug` is reactive, because it captures only after someone enables it, which is after the incident it was needed for. So every call that crosses to another system shows what goes out and what comes back by default, and `debug` is for steps inside the service that do not cross to another system. This replaces the first A1 draft, which put `call.start` at `debug` in production, where the production level (`info`) dropped it.
- Field names follow the Decision's base fields: the event name is in `event`, and pino's defaults are renamed so the line carries `timestamp` (ISO 8601) and `message`, not `time` and `msg` (`app.module.ts`, `messageKey` and `timestamp`). A call line's `message` is its event name; a failure line's `message` is the safe message.
- Upstream clients send their requests through one shared HTTP class, `UpstreamHttpClient`, whose `send()` runs the attempt inside the shared call logger. Repositories extend `BaseRepository`, which holds the database client in an ES private field and exposes it only inside `logged_db_call`. The gates below block the listed forms of making a call another way; a form not on the list is caught in review (Known Residual Risks).

**Enforcement.** Each gate blocks the forms it names, and no more. The list of banned forms is data: `CALL_LOGGING_BANS` in `eslint.config.mjs`, and `test/ci/lint-gates.spec.ts` fails unless a fixture names and proves each entry. A form not on the list is outside the gates (Known Residual Risks).

| Claim | Gate | Proved by |
|---|---|---|
| A repository reaches the client it inherits only through `logged_db_call` | `BaseRepository` holds the client in the ES private field `#prisma`; `this.prisma` and `this.#prisma` in a subclass fail `tsc` | `test/ci/lint-gates.spec.ts` compiler fixtures; `base.repository.spec.ts` |
| A class injecting the readiness check can only ping | `PrismaHealthCheck` holds the client in `#prisma`; `check['prisma']` fails `tsc` | compiler fixture `via-health-check.service.ts`; `prisma-health.check.spec.ts` |
| The listed database clients and drivers are imported only in `src/prisma/prisma.service.ts` | `CALL_LOGGING_BANS.db_modules` and `db_module_prefixes` (`@prisma/*`, `.prisma/*`, `pg`, `pg-pool`, `pg-*`, `postgres`; type-only imports allowed elsewhere) | lint fixtures, bypass 1 |
| `PrismaService` is imported only in `prisma.service.ts`, `prisma.module.ts`, `prisma-health.check.ts` and `BaseRepository`, and never re-exported | the `PrismaService` and `src/prisma/` index patterns, and `CALL_LOGGING_BANS.syntax` in every `src/` file: `export { PrismaService }` under any name, an aliased or namespace import of it (so `export { Db }` of an alias cannot hide it), a default or `const` export of it or of `ns.PrismaService`, and `export *` of its module | lint fixtures, bypass 6 |
| Every class in a `*.repository.ts` file is a `BaseRepository` | the extends rule on class declarations and class expressions | lint fixtures, bypass 4 |
| The global `fetch` is used only in `upstream-http.client.ts`, inside `#fetch` | `CALL_LOGGING_BANS.globals` and `properties` (`fetch`, the global objects, `WebSocket`, `EventSource`, `globalThis.fetch` and similar), `no-eval` and `no-new-func` elsewhere; `#fetch` is an ES private method no other class can name (`tsc`) | lint fixtures, bypass 2; compiler fixture `private-fetch-subclass.client.ts` |
| The listed network modules, loaders, libraries and loader properties are not used in any `src/` file | `CALL_LOGGING_BANS.network_modules`, `network_module_prefixes`, `properties` and `named_imports`, in every `src/` file, `upstream-http.client.ts` included; jose's `createRemoteJWKSet` is allowed in `src/mcp/auth/jwks-token.verifier.ts` only. A named-import ban covers the static import, the namespace import, `export ... from`, the module's default export (`import m from`, `import { default as m }`, `export { default } from`, `export { default as j } from`), and `import()` of the module (so `(await import(m)).x` and destructuring from it) outside the allowed file | lint fixtures, bypass 3, one per form |
| In `upstream-http.client.ts`, the global `fetch` is referenced only inside `#fetch`, and `#fetch` only as a direct call inside the `with_call_logging` callback | `test/ci/architecture-gates.spec.ts` parses `src/` | architecture fixtures, bypass 5 |
| The test transport cannot replace the network in production | `UpstreamHttpClient` throws `UpstreamTransportInProductionError` at construction when a transport is passed and either the injected config or `process.env.NODE_ENV` says production (a factory with a fake config does not bypass it); a 3xx or a response marked `redirected` is refused whatever the transport | `upstream-http.client.spec.ts` |
| Every ban entry and every claimed form has a flagged fixture | `lint-gates.spec.ts` reads `CALL_LOGGING_BANS` from `eslint.config.mjs` and fails unless a fixture names and proves each entry, and unless each claimed form (each module import form, each named-import form, each re-export form) has a fixture flagged by that form's own rule or selector: every `no-restricted-syntax` selector message carries its own unique `[form: ...]` tag; the test reads every tag from the config, requires the set to equal a committed list, and requires a fixture flagged with each tag, so deleting any one selector fails it even when another still flags the same fixture | the coverage tests themselves |

The listed import forms are covered: static `import`, `export ... from`, `import x = require()`, `require()`, `import()` (a computed `import()` is banned outright), and the loader properties in `CALL_LOGGING_BANS.properties`. The gates apply to production source under `src/` in `.ts`, `.tsx`, `.mts` and `.cts` files. Spec and test files are outside them, and production source may not import a `*.spec.*` or `*.test.*` file.

**Request fields on every line (review round 5).** pino-http binds the serialized request to every line written while serving it, so its serializer (`log-request-fields.ts`) enforces the Decision's header allowlist: the method, the URL path without its query string, and only `user-agent`, `mcp-method`, `mcp-name` and `mcp-protocol-version`, each at most 256 printable ASCII characters. Every other header, credentials included, is dropped by construction. The "request completed" line carries the request's `trace_id` and the real status code. `mcp_name` and `mcp_method` are bounded like `request_id` on the `mcp.request` line (an unsafe `mcp_name` is omitted, an unsafe `mcp_method` logs as `invalid`), and so is the method in the guard's 429 warning. The exception filter's 401/403 line logs the path without its query string and no client IP.

**App faults and SDK reports (review rounds 6 to 9).** An exception in the app's own code inside a callback the SDK calls is logged by the app-callback guard (`app-fault.ts`) when it is thrown: one `failure` at `error` with the request's trace context. The guard wraps the server factory (`mcp.module.ts`) and, through the registration methods (`mcp-server.factory.ts`), every tool, resource and prompt handler, every `ResourceTemplate` list and completion callback, every notification handler and every function-valued config property such as a scope challenge resolver. It then rethrows a sanitized `AppFaultError` with a generic message, so the caller never receives the exception's text. A known `AppError` passes through unchanged, since its message is written for the caller. Nothing about an app fault depends on the SDK's error hooks or on the response.

The SDK's error hooks (`createMcpHandler`'s `onerror` on the modern leg, each McpServer's `server.onerror` on the legacy leg) go through `sdk-error.ts`. A report of a fault the guard already logged, as the same object or rewrapped in a new Error whose text carries a per-process random tag, is skipped, so each fault is logged once. Every other error the SDK reports is logged once, when it is reported, at `warn`: `mcp.client_rejection` when the class list (`UnsupportedProtocolVersionError`, `MissingRequiredClientCapabilityError`) or the five message prefixes (`Rejected inbound request`, `Unsupported Media Type`, `Not Acceptable`, `Invalid Request`, `Bad Request`) name a client-request rejection, with that reason; otherwise `mcp.sdk_error` with reason `unrecognised`. The lists choose the event and the reason, never the level. `call-logging.e2e.spec.ts` triggers each class and prefix through the real SDK; `sdk-error-origin.e2e.spec.ts` holds the reviewers' probes of rounds 8 and 9 and a wiring test that registers a throwing tool, scope resolver, resource, resource template, prompt and notification handler through the real factory and requires exactly one `failure` for each.

**requestState rejections.** The app's verify hook logs its own outcome, since the SDK rewraps whatever it throws: the SDK codec rejecting the state (`malformed`, `mac`, `expired`, `bind`, thrown as plain `Error`s) logs one `mcp.request_state_rejected` line at `warn`, never the state; anything else the hook throws logs one `failure` at `error`. Either way the hook rethrows a tagged error, so the SDK's report of it is skipped, and the caller receives only the SDK's fixed `Invalid or expired requestState`. The tampered-state case in `tools.widgets.e2e.spec.ts` and the verify-fault case in `sdk-error-origin.e2e.spec.ts` pin both paths against the real SDK.

**Failure lines.** Every unexpected exception produces one line `{ event: "failure", error_class, message, trace_id, ...base, ...principal }` at `error`. `message` is the server's own safe message. The line never includes a stack trace built from user input, a request or response body, or tool arguments.

The SDK's own `tools/call` handler wraps input validation, the tool handler and output validation in one try/catch and, for anything except its own elicitation-redirect error, returns the thrown error's raw `.message` to the caller as a tool result. A tool handler that lets an unexpected exception escape its own try/catch would otherwise leak that raw message. `install_tool_error_wrapper` closes this: installed once, before any tool registers, it wraps every tool's callback, rethrows a known `AppError` unchanged (its message is already safe), and maps anything else to one generic `isError` result plus a failure line, exactly as above. Input validation failures are unaffected. They fail before a tool's callback runs at all, so they never reach this wrapper, and continue to return the SDK's own message as a tool result with `isError: true`, per the 2026-07-28 spec.

**One trace id per request.** The trace id is resolved once, when the request arrives, and carried to every line produced while serving it, through request-scoped context. It is always a W3C trace id, so it travels upstream in `traceparent`. A caller's own `x-request-id`, when it is not W3C-shaped, never becomes the trace id; when safe (at most 128 printable ASCII characters) it rides in the same context and is logged as `request_id` next to `trace_id`. Before this amendment, a request without a trace header could get one random id on its `mcp.request` line and another on its upstream lines.

**Restatements updated.** The Decision paragraph that named `upstream.call`, the Failure Modes Prevented table, and this ADR's Requirements (MCP-NFR-OBS-0003 and MCP-NFR-OBS-0004 added). Review round 2 narrowed MCP-NFR-OBS-0003's statement to the server's own code and named the readiness ping (`src/prisma/prisma-health.check.ts`) as its one exemption, and updated CLAUDE.md (Upstream APIs, Database, Logging) and `.ai/standards/typescript/architecture.md` to match the gates. Review round 3 set `call.start` to `info` in every environment (the Levels bullet, MCP-NFR-OBS-0003's statement and acceptance, CLAUDE.md Logging), renamed the logged field names to the Decision's (`timestamp`, `message`, plus `event`), made database operations the method names, amended ADR-MCP-0003 (Amendment A1) for `PrismaHealthCheck`, and rewrote the Enforcement table and Known Residual Risks to the round 3 gates. Review round 4 reshaped every enforcement claim to name the listed forms (`CALL_LOGGING_BANS`, the architecture scan) instead of "every" or "no other file", listed the known unlogged calls by file in MCP-NFR-OBS-0003 and Known Residual Risks, amended the Decision's `trace_id` source so every id is W3C-shaped, and stated the level of a final `429`. The review notes below that describe `upstream.call` are historical and left as written.

**Requirement scope note (2026-09-30).** MCP-NFR-OBS-0004's statement covers the failure LINE (one per unexpected exception, correlated trace id). The companion requirement that the TOOL RESULT itself never carries a raw exception message is the existing MCP Rules § Tools rule ("Never return stack traces, SQL, upstream bodies or internal ids"), not a new observability requirement; `install_tool_error_wrapper` is how this ADR's own mechanism (the failure event) is wired to close that gap for exceptions a tool's own try/catch does not cover, rather than a second requirement duplicating it.

## Amendment A2 (2026-09): one machine rule for logs and the caller

**Date:** 2026-09. Found by the review of the ADR-MCP-0010 A1 implementation.

The code compared `sub` with `client_id` when `client_id` was present and with `azp` only otherwise, so a token with `sub=alice`, `client_id=bob` and `azp=alice` was logged as `user`. The rule is now: `machine` when the token has no `sub`, or when `sub` equals `client_id`, or when `sub` equals `azp`, each compared on its own and read as own string claims. ADR-MCP-0010 A1 (MCP-FR-0011) uses the same function to set the caller's `principal_kind` (`client` for `machine`), so the log field and the owner key never disagree.

**Restatements updated.** The Decision's principal-fields paragraph, and the Open Question on whether the machine rule is a reliable signal (now names `azp` and no longer defers to ADR-MCP-0010's answered question).

**Guard warning.** ADR-MCP-0008 A2 keys the rate limit by the owner key alone, so the guard's 429 warning now logs that key and no `Mcp-Method` value. Amendment A1's bound on the method in that warning has no method left to bound; the bound on `mcp_method` in the `mcp.request` line is unchanged.

## Non-Goals

- This ADR does NOT choose a log backend or an error tracker. Each deployment adds its own.
- This ADR does NOT add metrics or distributed tracing through OpenTelemetry. `traceparent` is propagated so a later ADR can add OTel without changing log fields.
- This ADR does NOT use the MCP logging RPC. It is deprecated in 2026-07-28.
- This ADR does NOT cover rate limiting. That stays in ADR-MCP-0008.
- This ADR does NOT define audit logging of business actions. A future ADR adds it if a server needs a tamper-evident trail.
- This ADR does NOT log individual SQL statements. Database calls are logged per repository method (amendment A1).

## Trust Boundaries

| Boundary | What crosses | Validation | Attacker-on-left cannot... |
|---|---|---|---|
| Client ↔ logger | `traceparent`, `x-request-id` | Format check; invalid values replaced | Inject log lines or fields through the trace id |
| Tool ↔ logger | Summary fields only | Arguments and results never passed to the logger; fail-closed redaction | Get user data or tokens written to logs |
| Server ↔ upstream API | `traceparent` | Generated by the server from the validated trace id | Receive a trace id the client controlled without validation |

## Known Residual Risks

- A developer logs an argument explicitly in a new tool. Compensating control: the marker-string CI test covers the example tools; new tools must add their own case (Tests rule in CLAUDE.md).
- stdout logs are only as safe as the platform that collects them. Compensating control: none in this template.
- Known calls to another system with no call.start/call.end lines, by file:
  - `src/prisma/prisma-health.check.ts`: the readiness ping (`SELECT 1`). Orchestrators poll readiness every few seconds, and one pair per ping would flood the call logs; a failed ping shows as a 503 on the probe. The client is an ES private field, so a class that injects the check can only ping, and ADR-MCP-0003 Amendment A1 records the check as the one consumer of `PrismaService` outside the repositories.
  - `src/prisma/prisma.service.ts`: `$connect` at startup and `$disconnect` at shutdown. A failed or hung connect fails or stalls startup, which the platform sees; nothing logs a call.start for it.
  - `src/mcp/auth/jwks-token.verifier.ts`: jose fetches and caches the JWKS itself. A verification failure is still logged on the `mcp.request` line as a 401. `createRemoteJWKSet` is banned in every other file.
- The gates block the forms listed in `CALL_LOGGING_BANS` and the architecture scan, and nothing else. Module loading or network access by a form not on the list is outside the gates and is caught in review. Examples the reviews of this amendment raised, which no gate detects: a value followed through a variable or a computed key (`const r = require; r('node:http')`); reflection (`Reflect.get(process, 'getBuiltinModule')`, a `ModuleRef.get` of a class read from `design:paramtypes`); constructor tricks (`(() => 0).constructor('return this')`); and an installed client package that is not on the list. Compensating control: code review, and a fixture plus a list entry for each form found (the coverage test then keeps it covered).
- A fault inside the MCP SDK itself, as opposed to the app's code, is reported only through the SDK's error hooks and logs as `mcp.sdk_error` (or `mcp.client_rejection` when its text matches a listed prefix) at `warn`, not as a `failure` at `error`. The SDK reports its own faults and its rejections of client requests through the same hooks with no reliable signal to tell them apart, and deciding by the response status failed both ways in review. Compensating control: every such report is logged once, at once, with the request's trace id, so a rise in `mcp.sdk_error` is visible and queryable; alerting on it is the deployment's job.
- A repository can copy the client out of a `logged_db_call` callback into a field and query it later without logging. Compensating control: code review; no gate detects it.

## Rollback Plan

Logging changes are code only. A defect is fixed forward. No persisted data depends on log format.

## Consequences

**Positive:**
- Every MCP call is queryable by trace id, tool, outcome and caller.
- User data and credentials stay out of logs by construction and by test.

**Negative:**
- Debugging a bad argument needs a local reproduction, because arguments are never logged (accepted).
- Shipping and alerting are left to each deployment (tracked as residuals).

**Neutral:**
- ADR-MCP-0008 is narrowed to rate limiting by amendment A1.

## Alternatives Considered

### Keep ADR-MCP-0008 unchanged

It already gives JSON logs and header redaction. Rejected because it has no MCP method or outcome, no principal fields, no trace id propagation, and it would still combine two domains.

### Log arguments with field-level redaction

Useful for debugging. Rejected because a model can place user data in any argument, and a redaction list cannot know every field of every future tool. Not logging arguments at all is the only rule that holds for tools not yet written.

### Use the MCP logging RPC to send logs to the client

Deprecated in 2026-07-28, and it sends server logs to the caller, which is the wrong audience for operational data.

## Open Questions

- Q: Which log backend and error tracker should the first server use? Owner: @hpartidas. Resolve by: first server made from the template.
- Q: Is the machine rule (no `sub`, or `sub` equal to `client_id`, or `sub` equal to `azp`; amendment A1) a reliable signal for machine callers on the chosen authorization server? A human whose `sub` equals the `azp` of the client they signed in through would be classified as a machine. Owner: @hpartidas. Resolve by: the first deployment's authorization server. (ADR-MCP-0010 A1 answered which claim carries a machine client's subject; it did not settle this reliability question.)

## References

- [MCP 2026-07-28 deprecated features (logging)](https://modelcontextprotocol.io/specification/2026-07-28/deprecated)
- [W3C Trace Context](https://www.w3.org/TR/trace-context/)
- [ADR-MCP-0008: Structured logging and rate limiting](./adr-mcp-0008-observability-and-rate-limiting.md), narrowed by amendment A1
- [ADR-MCP-0009: Stateless JWT verification](./adr-mcp-0009-stateless-jwt-resource-server.md)

## Adversarial Review

### Drafting-time review (2026-09-29), author-played, with known limitations

- **SR**: Can a crafted trace id inject log content? It is validated against a fixed pattern and replaced otherwise. Status: AUTHOR-CLAIMED
- **DOE**: Are error-level lines only real faults? MCP-NFR-OBS-0002 tests both directions. Status: AUTHOR-CLAIMED
- **AIE**: The redaction test uses planted markers, so removing a redaction path turns it red. Status: PENDING-VERIFICATION

### MCP-NFR-OBS-0001 implementation review (2026-09-29)

- **AIE**: Fail-proof performed on `test/mcp/observability.e2e.spec.ts` (the 7 tests tagged `[MCP-NFR-OBS-0001]`): commented out `this.requestLogger.attach(request, reply)` in `mcp.module.ts` (the route's first `onRequest` hook), leaving `done()` as a no-op pass-through. All 7 tests failed red (`Received length: 0`, no `mcp.request` line captured for any of ok / input_required / is_error / jsonrpc_error / 401 / 405 / the no-tool-data assertion). Restored the call; all 7 passed green again. Status: VERIFIED.
- **SR**: Does the summary line ever carry tool arguments, results, or the token? The implementation reads only response BYTES for outcome classification (`classify_mcp_response`) and never logs them; a dedicated test (`[MCP-NFR-SEC-0010]` in the same file) asserts the serialized line contains neither the minted token nor a tool result field (`gizmo`, the seeded widget name). Status: VERIFIED (test-backed).
- **AIE**: Does `jsonrpc_code` get reported for the pre-dispatch rejections (401/403/405/429) the Decision names? `isJSONRPCErrorResponse`'s schema requires `id: string | number`, and this template's own rejection bodies use `id: null` (JSON-RPC 2.0 §5 allows this when the request id is undeterminable), so the strict SDK guard alone misses 403/405/429's real `error.code`. `classify_mcp_response` falls back to a duck-typed `jsonrpc_error_code` reader for this case; the 401 OAuth challenge body (`{"error":"invalid_token",...}`, a STRING `error`, not an object) still correctly reports no code. Covered by `mcp-request-outcome.spec.ts` (13 cases) and the e2e 405 case. Status: VERIFIED (test-backed).

### upstream.call implementation review (2026-09-29)

- **AIE**: Fail-proof performed on the four upstream call logging tests in `example-directory.client.spec.ts`: commented out `this.pinoLogger.info(fields, 'upstream.call')` in `log_upstream_call`. All 4 failed red (0 or fewer calls than expected). Restored the call; all 4 passed green again. Status: VERIFIED.
- **DOE**: Does a retry really produce one line per attempt, not one line for the whole `lookup()` call? Verified by a dedicated test asserting two separate `pinoLogger.info` calls, `attempt: 1` on the first (the 429) and `attempt: 2` on the second (the 200), both carrying the SAME trace id. Status: VERIFIED (test-backed).
- **SR**: Is `traceparent` ever forwarded upstream in a malformed shape? `build_traceparent_header` refuses any `traceId` that is not exactly 32 lowercase hex characters, the `x-request-id`/random-UUID fallbacks in `resolve_trace_id_core` never reach the header. Tested both ways (valid 32-hex → header set and pattern-matched; a non-hex id → header absent). Status: VERIFIED (test-backed).
- **AIE**: Does the upstream.call line's `trace_id` actually correlate with the SAME request's `mcp.request` line? Only when the incoming request carried a `traceparent` or `x-request-id` header, `resolve_trace_id_core`'s random-UUID fallback is called independently by `McpRequestLogger` (reading `request.raw`, a Node `IncomingMessage`) and by the `upstream.lookup` tool (reading `ctx.http.req`, a web-standard `Request`), so two calls with neither header present resolve two DIFFERENT random ids for what is otherwise the same request. Status: KNOWN RESIDUAL, not tested as a cross-line equality; both lines are individually correct and never silently wrong, just uncorrelated in that one case.

### Amendment A1 implementation review (2026-09-30)

- **AIE**: Fail-proof performed on the shared call logger (`src/common/observability/call-logger.ts`'s internal `log` helper, used by both the upstream client and the database wrapper): emptied it so it never calls `pinoLogger[level](...)`. Ran the 24 tests tagged `[MCP-NFR-OBS-0003]` (`call-logger.spec.ts`, `example-directory.client.spec.ts`, `widgets.repository.spec.ts`). All 24 failed red (0 calls where 1 or 2 were expected). Restored the call; all 24 passed green again. Status: VERIFIED.
- **AIE**: Fail-proof performed on the failure event (`src/common/observability/failure-logger.ts`'s `log_failure`): emptied the function body so it never calls `pinoLogger.error(...)`. Ran the tests tagged `[MCP-NFR-OBS-0004]` across the exception filter, all three tools, and the end-to-end failure test. All 5 affected suites failed red. Restored the body; all passed green again. Status: VERIFIED.
- **AIE**: Fail-proof performed on the single trace id mechanism (`src/common/observability/trace-context.ts`'s `run_with_trace_context`): made it call `fn()` directly without establishing the AsyncLocalStorage store, so every downstream `get_trace_id()` call sees no request context. 10 tests across `trace-context.spec.ts`, `example-directory.client.spec.ts`'s traceparent and call.start tests, and the end-to-end correlation test (`call-logging.e2e.spec.ts`) failed red, each downstream call falling back to its own fresh random id instead of the request's one, exactly reproducing the cross-line divergence this amendment closes. Restored the assignment; all passed green again. Status: VERIFIED.
- **DBA**: Does the repository wrapper (`BaseRepository.logged_db_call`) share the same logging path as the upstream client, or a separate one that could silently drift between them? Read `with_db_call_logging` in `call-logger.ts`: it calls the SAME `with_call_logging`/`log` the upstream client uses. The call-logger fail-proof above failed both the client's and the repository's tagged tests in one drill, which is direct proof the two cannot drift independently, since disabling one line broke both. Status: VERIFIED (test-backed, one drill covers both).
- **SR**: Does a `failure` line ever carry the exception's own message or a stack trace? `log_failure` only accepts a caller-supplied `message` string and the exception's constructor name (`error_class`), never `err.message` or `err.stack`. Every failure-event test plants a distinguishing string in the thrown error (`connection reset`, `boom`, `secret internal detail`) and asserts it does not appear anywhere in the serialized log line. Status: VERIFIED (test-backed).
- **AIE**: Is the known residual from the `upstream.call` implementation review (two independent random-UUID fallbacks for the same request) actually closed, not just moved? `resolve_trace_id_from_fetch_headers` is deleted; `upstream-lookup.tool.ts` no longer resolves a trace id at all, it reads `get_trace_id()` from the same request-scoped context `mcp.module.ts`'s first `onRequest` hook establishes. `test/mcp/call-logging.e2e.spec.ts`'s correlation test drives a real request with neither `traceparent` nor `x-request-id`, the case that previously diverged, and asserts the `mcp.request`, `call.start` and `call.end` lines share one `trace_id`. Status: VERIFIED (test-backed).
- **SR**: `@modelcontextprotocol/server` 2.2.0's `tools/call` handler wraps input validation, the tool callback and output validation in one try/catch (`setToolRequestHandlers` in `mcp-DYuW2ZSs.mjs`) and, for anything except its own `UrlElicitationRequired` protocol error, returns `createToolError(error.message)`, the raw thrown message, straight to the model. Every tool in this template already catches its OWN known errors, but a call outside a tool's try/catch (confirmed in `widgets-delete.tool.ts`: `deps.requestState.codec.mint(...)` runs unwrapped) or a genuine bug would have leaked a raw internal message, violating MCP Rules § Tools ("Never return stack traces, SQL, upstream bodies or internal ids"). `install_tool_error_wrapper` closes this centrally: a thrown `AppError` is rethrown unchanged (its message is already safe, so the SDK's own mapping is unaffected), anything else becomes one generic `isError` result plus a `failure` line. Status: VERIFIED (test-backed, see the implementation review below).

### tool-error-wrapper implementation review (2026-09-30)

- **AIE**: Fail-proof performed on `install_tool_error_wrapper` (`src/common/observability/tool-error-wrapper.ts`): made it return immediately without wrapping `server.registerTool`. Ran the tests tagged `[MCP-NFR-OBS-0004]`: `tool-error-wrapper.spec.ts`'s own two error-path tests failed red (the planted marker `planted-marker-connection-string-secret` reached the test as an unhandled rejection instead of a mapped `isError` result), and the end-to-end backstop test in `call-logging.e2e.spec.ts` failed red (`Received: "planted-marker-db-connection-string-secret"` where the generic message was expected). Restored the wrapping; all 3 passed green again. Status: VERIFIED.
- **AIE**: Does the wrapper actually reach a call outside a tool's own try/catch, not just errors already inside it? `widgets-delete.tool.ts`'s `deps.requestState.codec.mint(...)` call (the MRTR first-call path) has no try/catch of its own. The end-to-end test forces the REAL `RequestStateProvider`'s `codec.mint` to reject (`jest.spyOn(provider.codec, 'mint')`, the singleton instance read via `harness.app.get(RequestStateProvider)`) and asserts the caller still gets the generic safe message, not the SDK's raw `createToolError(error.message)`. Status: VERIFIED (test-backed).
- **AIE**: Does a known `AppError` really keep its OWN message, not the generic one? `tool-error-wrapper.spec.ts`'s first test throws a real `NotFoundError` at the wrapper boundary and asserts it is rethrown as the SAME instance (`rejects.toBeInstanceOf(NotFoundError)`), with no `failure` line logged for it, distinguishing "known, already-safe" from "unexpected." Status: VERIFIED (test-backed).
- **AIE**: Does an input validation failure still reach the model as an `isError` tool result with the SDK's own message, unaffected by this wrapper? `validateToolInput` runs BEFORE the wrapped callback in the SDK's own `tools/call` handler, so the wrapper's try/catch never sees it. `call-logging.e2e.spec.ts` calls `widgets.get` with `id: 'not-a-uuid'` (fails `WidgetIdInputSchema`'s `z.uuid()`) and asserts `isError: true` with a message matching `/input validation error/i`, the SDK's own wording, confirming the wrapper changed nothing on this path. Status: VERIFIED (test-backed).

### Review round 1 fixes (2026-09-30)

Four Must Fix findings from the conformance review and the adversarial rule review of this amendment, fixed in the same working tree. Each fix below carries its own fail-proof: the mechanism was disabled directly in the working tree (never `git stash`, never `git checkout`), the tagged test was run and observed red, then the change was restored from the same edit and the test was run again to confirm green.

- **Output-schema failures skip the failure path (adversarial review Must Fix 1).** `install_tool_error_wrapper` (`src/common/observability/tool-error-wrapper.ts`) now validates a successful result's `structuredContent` against the tool's own `outputSchema`, inside its own try/catch, before returning to the SDK. On a mismatch it logs one `failure` line and returns the generic `isError` result, so the SDK's own later `validateToolOutput` check never sees an invalid output and never returns its raw validation message. Fail-proof: replaced the validation block with a bare `return result;`, then ran the tests tagged `[MCP-NFR-OBS-0004]` in `tool-error-wrapper.spec.ts` and `test/mcp/call-logging.e2e.spec.ts`. Both failed red: the unit test received the raw invalid `structuredContent` with `isError` unset, and the end-to-end test received the SDK's own raw message ("Output validation error: Invalid structured content for tool widgets.get: createdAt: Invalid ISO datetime") in place of the generic one. Restored the validation block; both tests passed green again. Status: VERIFIED.

- **Duplicate log for one fault (adversarial review Must Fix 2, conformance review Design Adequacy Must Fix).** `all-exceptions.filter.ts`'s 5xx branch no longer calls the plain NestJS `Logger.error(...)` with the exception's own `.stack`; `log_failure` is the only call left, so one fault produces exactly one line. Fail-proof: reintroduced the removed `this.logger.error('Server error', exception.stack)` call alongside `log_failure`. Three tests in `all-exceptions.filter.spec.ts` failed red, including the one asserting that no raw exception text reaches the log stream (the reintroduced call logged "Error: boom" verbatim). Restored the single-call branch; all 15 tests in the file passed green again. Status: VERIFIED.

- **SDK onerror hook (conformance review Design Adequacy Must Fix).** `handle_sdk_error` in `mcp.module.ts` now calls `log_failure` instead of the plain NestJS `Logger`, so an SDK-internal fault produces a `failure` event with `trace_id` and principal fields, the same as every other unexpected exception in this template. Fail-proof: replaced the `log_failure` call with a no-op. The tagged test in `mcp.module.spec.ts` failed red (`pinoLogger.error` received 0 calls, expected 1). Restored the call; all 9 tests in the file passed green again. Status: VERIFIED.

- **Nothing enforces the call logger (adversarial review Must Fix 3).** `eslint.config.mjs` now bans a bare `fetch()` call under `src/` outside `src/upstream/**`, bans importing `PrismaService` outside `src/prisma/**` and `*.repository.ts` files, and requires every `*.repository.ts` class to extend `BaseRepository`. `test/ci/architecture-gates.spec.ts` adds a fourth, non-ESLint check, tagged `[MCP-NFR-OBS-0003]`, that fails when a file under `src/upstream/**` calls `fetch()` without importing the call logger. Fail-proof: removed `PRISMA_SERVICE_PATH` from the combined `no-restricted-imports` rule (the `child_process` ban, sharing that same rule key, stayed active) and emptied the rule bodies of the fetch-ban and repository-extends blocks. The three corresponding "flags a violation" tests in `architecture-gates.spec.ts` failed red; the seven positive-control tests, proving each gate does not fire on an exempted path, stayed green throughout. Restored all three rule bodies; all 10 tests in the file passed green again. The fourth check, the outbound-call-without-logger architecture test, has no global mechanism to toggle: it is a pure function invoked directly against a real compliant file and a planted violating fixture in the same test run, so its own paired test already proves it fires without a separate drill. Status: VERIFIED.

### Review round 2 fixes (2026-09-30)

An adversarial review of round 1 showed its gates were spelling checks: six bypasses passed lint and tests on HEAD 9eeac69, and the conformance review found the health probe exemption recorded only in an eslint comment. Each is closed by the Enforcement table in Amendment A1 and proved by a fixture:

- **Raw Prisma client (bypass 1).** `import { PrismaClient } from '@prisma/client'` anywhere in `src/`. Now banned outside `src/prisma/**` in every import form, with the adapter, `pg` and `postgres`. Status: VERIFIED (fixtures).
- **`globalThis.fetch` (bypass 2).** The round 1 ban matched only the bare `fetch` identifier. Now `fetch` and the four global objects are banned, so aliasing is closed too. Status: VERIFIED (fixtures).
- **Node HTTP modules and HTTP libraries (bypass 3).** No ban existed. Now banned in every import form, plus `process.getBuiltinModule`. Status: VERIFIED (fixtures).
- **A subclass querying `this.prisma` (bypass 4).** The client is now an ES private field, so the call fails `tsc`, and a subclass taking its own `PrismaService` fails lint. Status: VERIFIED (compiler and lint fixtures).
- **The upstream check read imports, not calls (bypass 5).** A client that imported the call logger and called `fetch` outside it passed. The architecture test now parses source and checks where `fetch` and `fetch_impl` are called. Status: VERIFIED (fixtures).
- **PrismaService by a relative path (bypass 6).** The round 1 ban matched only `@/prisma/prisma.service`. Now a regex matches the module by basename, with or without an extension. Status: VERIFIED (fixtures).
- **Health probe exemption undocumented (conformance).** The health controller also conflicted with ADR-MCP-0003 by importing `PrismaService`. The ping moved to `PrismaHealthCheck` in `src/prisma/prisma-health.check.ts`, exported by the Prisma module; the controller injects it, and the lint exemption for the controller is gone. The unlogged ping is named in MCP-NFR-OBS-0003, CLAUDE.md § Database and Known Residual Risks. Status: VERIFIED (fixtures: a controller importing `PrismaService` is flagged, one injecting `PrismaHealthCheck` and the check file itself are clean).

Fail-proofs, each disabled in the working tree after the code was committed, then restored from a file copy (never `git stash`, never `git checkout`):

- Emptied the `no-restricted-globals` and `no-restricted-properties` lists: 10 of 54 tests in `lint-gates.spec.ts` failed red. Restored: 54 passed.
- Removed the HTTP module pattern from the base import ban: 14 of 54 failed red. Restored: 54 passed.
- Narrowed the `PrismaService` regex to the alias only: 2 of 54 failed red (the relative-path and extension fixtures). Restored: 54 passed.
- Made the client a TypeScript `protected` property instead of `#prisma`: 3 of 56 failed red across `lint-gates.spec.ts` and `base.repository.spec.ts`. Restored: 56 passed.
- Added a `fetch_impl` call outside `with_call_logging` in `upstream-http.client.ts`: 1 of 3 in `architecture-gates.spec.ts` failed red. Restored: 3 passed.

### Review round 3 fixes (2026-09-30)

The conformance review (9 findings) and the adversarial review (10 findings) of HEAD a80bc6a both returned REQUEST_CHANGES. Structural fixes where the bypass could be closed by construction, a named ban where it could not, and a residual risk for the rest:

- **`PrismaHealthCheck` leaked the client (conformance 1, adversarial 2).** The client is now the ES private field `#prisma`. Status: VERIFIED (compiler fixture `via-health-check.service.ts`, TS2551; `prisma-health.check.spec.ts`).
- **`src/prisma/**` was a blanket exemption, and a barrel could re-export `PrismaService` (conformance 2, adversarial 3).** The exemption is now `prisma.service.ts` for the client and drivers, plus `prisma.module.ts`, `prisma-health.check.ts` and `BaseRepository` for `PrismaService`. Importing `src/prisma/` by index or barrel is banned. Status: VERIFIED (fixtures `extra-client.ts`, `index.ts`, `barrel-*.ts`).
- **ADR-MCP-0003 conflict (conformance 3).** ADR-MCP-0003 Amendment A1 names `PrismaHealthCheck` as the one other consumer of `PrismaService`, with its restatements. Status: DONE.
- **`fetch_impl` reachable by `.call`, `.bind` or bracket access from a subclass (conformance 4, adversarial 8).** The raw call is now the ES private method `#fetch`; tests inject a transport. The scanner allows a `#fetch` reference only as a direct call inside the logger callback, and ignores `fetch` in a type position (adversarial 9). Status: VERIFIED (compiler fixture `private-fetch-subclass.client.ts`, TS18013 and TS7053; architecture fixture `upstream/upstream-http.client.ts`; `typeof-fetch-type.ts`).
- **Unbanned loaders and network APIs (conformance 5, adversarial 6 and 7).** Banned: `node:module`, `node:vm`, `node:dns`, `node:worker_threads` (and bare forms), `@modelcontextprotocol/client`, `WebSocket`, `EventSource`, `module.require`, `require.call`/`apply`/`bind`. `app.module.ts` now locates pino-pretty with `require.resolve` instead of `createRequire`. Reflection and constructor tricks are Known Residual Risks. Status: VERIFIED (fixtures).
- **Test files outside the gates, and `.tsx`/`.mts`/`.cts` not linted (adversarial 4 and 5).** Production source may not import a `*.spec.*` or `*.test.*` file, and lint and the scanner cover all four extensions. Status: VERIFIED (fixtures `imports-test-file.ts`, `tsx-fetch.tsx`, `cts-http.cts`, `mts-undici.mts`).
- **Class expressions in repository files (conformance 6).** The extends rule checks `ClassExpression` too. Status: VERIFIED (fixture `class-expr.repository.ts`).
- **Banned entries without fixtures (conformance 7).** `CALL_LOGGING_BANS` in `eslint.config.mjs` is the ban list as data; `lint-gates.spec.ts` fails unless a fixture names and proves each entry (48 entries). Status: VERIFIED.
- **Generic `Error` in the wrapper (conformance 8).** Now `ToolOutputSchemaError`. Status: VERIFIED (unit and end-to-end tests assert the `error_class`).
- **Operation names were not method names (conformance 9).** Operations are `widgets.find_by_id_for_owner` and so on; the prefix constant is `OPERATION_PREFIX`; `target` stays `db` as A1 states. Status: DONE.
- **`call.start` not written in production (adversarial 1).** Owner decision: `call.start` is `info` in every environment (`CALL_START_LEVEL`). Status: VERIFIED (`app.module.spec.ts` runs a real pino logger at the production level and captures both call lines).
- **No `event` field, and `time`/`msg` instead of `timestamp`/`message` (adversarial 10).** On origin/main the whole logger used pino's defaults, so the logger config was fixed, not this ADR. Status: VERIFIED (`call-logging.e2e.spec.ts` asserts the serialized field names).

Fail-proofs, each disabled in the working tree after the code was committed, then restored from a file copy (never `git stash`, never `git checkout`):

- `PrismaHealthCheck` client as a TypeScript `private` field: 2 of 107 failed red. Restored: 107 passed.
- `EventSource` dropped from `CALL_LOGGING_BANS`: 2 of 94 failed red (the fixture and the stale-tag check). Restored: 94 passed.
- Client-and-driver exemption widened back to `src/prisma/**`: 2 of 94 failed red. Restored: 94 passed.
- `ClassExpression` removed from the extends rule: 1 of 94 failed red. Restored: 94 passed.
- Scanner stopped requiring the logger callback for `#fetch`: 1 of 3 failed red. Restored: 3 passed.

### Review round 4 fixes (2026-09-30)

The conformance review (7 findings) and the adversarial review (8 findings, plus one pre-existing) of HEAD d7afbb1 both returned REQUEST_CHANGES, with every round 3 finding closed. The round 4 findings were gates narrower than their claims, so both the claims and the gates changed:

- **Claim shape (both reviews).** Every enforcement claim in this ADR, ADR-MCP-0003, CLAUDE.md, README, the architecture standard and the code comments now names the listed forms (`CALL_LOGGING_BANS`, the architecture scan), not "every" or "no other file". Known Residual Risks states once that a form not on the list is caught in review, with the reviewers' examples. Status: DONE.
- **"The one unlogged database call" was false (conformance 4).** MCP-NFR-OBS-0003 and Known Residual Risks list the known unlogged calls by file: the readiness ping, `$connect`/`$disconnect`, jose's JWKS fetch. Status: DONE.
- **Loader forms (conformance 1, adversarial 4).** Banned: `require.main`, `module.parent`, `module.constructor`, `process.mainModule`. Status: VERIFIED (fixtures).
- **Network modules inside the shared class (conformance 2).** `upstream-http.client.ts` no longer gets the network-module exemption; only the global `fetch` is allowed there. Status: VERIFIED (fixture `upstream/upstream-http.client.ts`).
- **Unlisted packages (conformance 3, adversarial 1, 2, 3, 5).** Banned: `pg-pool` and every `pg-*` package, `eventsource`, the `_http_*`/`_tls_*` internal aliases (bare and `node:`), `createFetchWithInit` from `@modelcontextprotocol/server`, and `createRemoteJWKSet` outside the JWKS verifier. Status: VERIFIED (fixtures).
- **Re-exported `PrismaService` (adversarial 6).** Re-exporting it under any name, as a default, or with `export *` of its module is banned in every `src/` file. Status: VERIFIED (fixtures `prisma.module.ts`, `base.repository.ts`, `export-all-prisma-service.ts`, `index.ts`).
- **Bindable test transport (adversarial 7).** Construction fails when `UPSTREAM_TRANSPORT` is bound in production, and a response marked `redirected` is refused whatever the transport. Status: VERIFIED (`upstream-http.client.spec.ts`).
- **pino-pretty lost the message (adversarial 8).** Development passes `messageKey` and `timestampKey` to pino-pretty. Status: DONE.
- **No hang test at the stated level (conformance 5).** `call-logging.e2e.spec.ts` runs the real app with a network function that never answers and asserts `call.start` and a `timeout` `call.end` with one `call_id`. Status: VERIFIED.
- **Level of a final 429 (conformance 6).** A `429` on the final attempt is a failure after retries and logs at `error`; earlier ones stay `warn`. Status: VERIFIED (`call-logger.spec.ts`, `example-directory.client.spec.ts`).
- **README wording (conformance 7).** Fixed to name the levels. Status: DONE.
- **No `traceparent` upstream without a caller trace header (adversarial, pre-existing).** Every trace id is now W3C-shaped (Decision amended above), and `traceparent` goes upstream on every attempt, with the call lines' id, outside a request too. Status: VERIFIED (`upstream-http.client.spec.ts`, `call-logging.e2e.spec.ts`).

Fail-proofs, each disabled in the working tree after the code was committed, then restored from a file copy:

- `pg-pool` dropped from `CALL_LOGGING_BANS`: 1 of 111 failed red (the stale-tag check; the `pg-` prefix still flags the fixture). Restored: 111 passed.
- Production transport guard disabled: 1 of 12 failed red. Restored: 12 passed.
- `redirected` check removed: 1 of 12 failed red. Restored: 12 passed.
- A final `429` back to `warn`: 3 of 42 failed red. Restored: 42 passed.
- Fallback trace id made non-W3C: 8 of 50 failed red. Restored: 50 passed.
- Re-export selectors removed: 5 of 111 failed red. Restored: 111 passed.

- **Follow-up: keep the caller's id (coordinator, after round 4).** A non-W3C `x-request-id` is not dropped: when safe (at most 128 printable ASCII characters) it is logged as `request_id` on the request's lines. Fail-proof: made the safe-id pattern match nothing; 4 of 53 tests in `app.module.spec.ts` and `call-logging.e2e.spec.ts` failed red. Restored: 53 passed. Status: VERIFIED.

### Review round 5 fixes (2026-09-30)

The conformance review (8 findings) and the adversarial review (6 findings, plus 3 pre-existing) of HEAD c99da6a both returned REQUEST_CHANGES:

- **Every request header on every line (adversarial 4 and pre-existing, security).** The call, `mcp.request` and "request completed" lines carried pino-http's whole `req`, so an `x-api-key` reached the logs. The `req` serializer now enforces the Decision's header allowlist, the "request completed" line carries `trace_id`, and `mcp_name` is bounded. Status: VERIFIED (`call-logging.e2e.spec.ts` plants `x-api-key`, `authorization`, `cookie` and an unknown header and finds none of their values in any captured line; fail-proof: serializer disabled, the test failed red on the planted `x-api-key`; restored, passed).
- **Named-import bans missed `import()` (conformance 1, adversarial 1).** `import()` of `@modelcontextprotocol/server` and of `jose` is banned outside the allowed file. Status: VERIFIED (fixtures for the member and destructuring forms of both; fail-proof: selectors removed, 5 of 120 red; restored, 120 passed).
- **Aliased re-export of `PrismaService` (adversarial 2) and unproven re-export selectors (conformance 4).** Aliased and namespace imports of `PrismaService` are banned, each re-export form has a fixture, and the coverage test requires a flagged fixture per claimed form. Status: VERIFIED (fail-proof: alias selector removed, 3 of 120 red; restored, 120 passed).
- **Transport refusal keyed on the injected config (adversarial 3).** Either the config or `process.env.NODE_ENV` saying production refuses. Status: VERIFIED (fail-proof: env check disabled, 1 of 13 red; restored, 13 passed).
- **`traceparent` parsed looser than W3C (adversarial 5).** Version `ff`, all-zero ids and a version-00 extra field are rejected; a later version is read by its first four fields. Status: VERIFIED (`app.module.spec.ts`).
- **Hang test did not order call.start (adversarial 6).** It now requires call.start's timestamp to precede call.end's by about the timeout. Status: VERIFIED (the reviewer's mutation, call.start moved into the `finally`, fails it with a 0 ms gap against at least 40; restored, passes).
- **`request_id` spec and requirement (conformance 6 and 7).** An `x-request-id` that became the trace id is not also logged as `request_id` (code changed to match this ADR's text), and `request_id` has its own requirement, MCP-NFR-OBS-0005, whose tests carry that tag. Status: VERIFIED.
- **Stale lint message, stale fixture comment, untested pino-pretty keys, orphaned JSDoc (conformance 2, 3, 5, 8).** Fixed; the pino-pretty keys have a test. Status: DONE.

### Review round 6 fixes (2026-09-30)

The conformance review (2 findings) and the adversarial review (2 findings, plus 3 pre-existing) of HEAD a23f221 both returned REQUEST_CHANGES:

- **Default import around a named-import ban (conformance 1).** The default export of `@modelcontextprotocol/server` and `jose` is banned outside the allowed file, with a `default` form in the per-form test. Status: VERIFIED (fixtures; fail-proof: default selectors removed, 3 of 122 red; restored, 122 passed).
- **Per-form coverage did not prove each selector (adversarial 1).** Each selector message names its form, and a form counts only when its own selector flags the fixture. Status: VERIFIED (the reviewer's mutation, the namespace selector deleted, now fails 1 of 122; restored, 122 passed).
- **SDK rejections logged as failures at error (adversarial 2).** Now one `mcp.client_rejection` line at `warn` and no `failure`; server faults unchanged. Status: VERIFIED (`sdk-error.spec.ts`; `call-logging.e2e.spec.ts` sends `{}` and finds no line at `error`; fail-proof: classification disabled, 11 of 23 red; restored, 23 passed).
- **`mcp_name` bound untested (conformance 2).** `mcp-request-logger.spec.ts` drives unsafe values through the logger. Status: VERIFIED (the reviewer's mutation, the bound reverted, fails 3 of 13; restored, 13 passed).
- **Pre-existing: unbounded `mcp_method`, the filter's URL and IP, `request completed` with `statusCode: null`.** Bounded, path only without IP, real status code. Status: VERIFIED (unit tests; e2e asserts `statusCode: 400`; fail-proof: response serializer disabled, 1 of 11 red; restored, 11 passed).

### Review round 7 fixes (2026-09-30)

- **Shared form tags left selectors unproven (conformance 1, adversarial 1).** Every selector now has its own tag, with a fixture per form (`export { default } from 'jose'`, `export { default as j } from` the SDK, both default-import shapes per module, `export default nsx.PrismaService`, `export const DbX = nsx.PrismaService`). Status: VERIFIED (the reviewers' deletions: the default re-export selector 3 of 128 red, the default-member selector 2 of 128, the variable-member selector 2 of 128; restored, 128 passed).
- **An unsupported protocol version wrote a failure at error (adversarial 2).** Classified by class. Status: VERIFIED (e2e; fail-proof: the class mapped to the wrong reason, 1 of 9 e2e cases red; restored, 9 passed).
- **The e2e test pinned one prefix of seven (conformance 2, adversarial 3).** The prefix list is the five the SDK emits in this app, each triggered through the real SDK, and this ADR and `sdk-error.ts` say exactly that. `Method not allowed` and `Parse error` are dropped: the SDK answers those without calling `onerror` here. Status: VERIFIED (fail-proof: `Unsupported Media Type` renamed in `sdk-error.ts`, 1 of 9 red; restored, 9 passed).
- **Legacy-leg rejections were not logged (pre-existing).** `server.onerror` goes through the same handler. Status: VERIFIED (`mcp-server.factory.spec.ts` both directions; e2e legacy cases; fail-proof: hook disabled, 4 of 9 red; restored, 9 passed).
- **A tampered requestState wrote a failure at error (coordinator).** Now one warn line with a fixed reason, never the state. Status: VERIFIED (`tools.widgets.e2e.spec.ts`; fail-proof: prefix renamed, 1 red; restored, passed).

### Review round 8 fixes (2026-09-30)

- **Classification by message failed both ways (adversarial 1, 2, 3; conformance 2).** A fault in the verify hook logged only a warn line; app code throwing client-rejection text or an SDK rejection class logged a client rejection; legacy client input (a JSON-RPC response, an error response, a progress notification for an unknown token) logged a `failure`. SDK errors are now classified by origin (above). Status: VERIFIED (`sdk-error-origin.e2e.spec.ts`, both legs; fail-proofs: marker disabled, 5 of 70 red; settlement ignoring the status, 2 of 25 red; verify note removed, 2 of 22 red; each restored and green).
- **Four `import()`/`require()` selectors could be deleted with the gate green (conformance 1).** Every selector carries its own tag, the test enumerates the tags from the config against a committed list, and a fixture proves each (`import()` and `require()` of the `src/prisma/` index and of a spec file). Status: VERIFIED (the reviewer's four deletions each fail 2 of 134; restored, 134 passed).

### Review round 9 fixes (2026-09-30)

- **Held SDK errors were dropped on disconnect, SDK faults during a 2xx or 4xx logged as client rejections, and a caller-made `-32603` (the listen limit) logged failures (conformance 1, adversarial 1, 2, 3).** Settlement by response status is removed: every SDK report is logged once, at once, at `warn`, and SDK-internal faults at `warn` are named in Known Residual Risks. Status: VERIFIED (`sdk-error-origin.e2e.spec.ts` disconnect case over a real socket; `sdk-error.spec.ts` for the listen-limit text).
- **Notification, resource, template and prompt faults never logged a failure, and their text reached the caller (adversarial 4, 5, pre-existing).** The guard logs at throw time, covers notification handlers and ResourceTemplate callbacks, and rethrows a generic `AppFaultError`. Status: VERIFIED (wiring test; each case asserts the planted text is absent from the response and the log).
- **The guard's wiring had no test (conformance 2).** The wiring test fails when either installation is removed. Status: VERIFIED (fail-proofs: factory-side installation removed, 7 of 20 red; module-side factory guard removed, 4 of 20 red; the dedupe of already-logged faults removed, 3 of 74 red; each restored and green).

### PR review

- Not started.
