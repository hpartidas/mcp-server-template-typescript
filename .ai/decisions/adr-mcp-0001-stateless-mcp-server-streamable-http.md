---
title: Stateless MCP server on Streamable HTTP
status: Proposed
type: decision
date: 2026-09
domain: api-design
amendments:
  - { id: A2, date: 2026-09, summary: Scope refusals before dispatch - insufficient_scope for a listed item, the SDK's own answer for an unlisted one }
  - { id: A3, date: 2026-10, summary: Conformance suite made required, run against the real chassis through a test-only fixture server and an auth proxy that carries a credential }
owners:
  - hpartidas
---

# ADR-MCP-0001 [Api-Design]: Stateless MCP server on Streamable HTTP

## Context

This repository is a template for remote Model Context Protocol (MCP) servers. It starts from the service template, which provides NestJS on Fastify, Zod configuration, Prisma, structured logging and CI. Servers made from it expose tools that call external APIs, and some tools that read a database. Every server made from the template inherits the protocol decisions recorded here, so a wrong choice repeats in each one.

The MCP specification revision 2026-07-28 changed the protocol in ways that decide the server's shape. It removed the `initialize` handshake and the `Mcp-Session-Id` header, so each request carries its protocol version and client capabilities in `_meta`. It requires `Mcp-Method` and `Mcp-Name` headers on Streamable HTTP requests. It replaced server-initiated elicitation, sampling and roots with multi round-trip requests (MRTR), where a tool returns `input_required` and the client retries with the answers. It added `ttlMs` and `cacheScope` to list and read results. It deprecated roots, sampling, the logging RPC, dynamic client registration and the HTTP+SSE transport.

The official TypeScript SDK implements this revision from `@modelcontextprotocol/server` 2.0.0. A check of the 2.2.0 source (see References) found that it mounts as one route on an existing Fastify instance, ships CommonJS and ESM builds, enforces the protocol headers and error codes, and serves MRTR over stateless HTTP. It does not attach Origin or Host validation, and it does not verify tokens. Those stay with the application.

## Decision

The template serves MCP revision 2026-07-28 as a stateless server on a single `POST /mcp` Streamable HTTP endpoint, implemented with `@modelcontextprotocol/server` 2.x mounted on the NestJS Fastify instance, and a change of spec revision or SDK major version requires a new or amended ADR.

The SDK owns the protocol: JSON-RPC parsing, the `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` checks, the MCP error codes (see Amendment A2 for the scope check that runs before it), `server/discover`, and the `ttlMs`/`cacheScope` fields. The application does not reimplement any of them. `McpModule` builds the handler with `createMcpHandler` and registers tools, resources and prompts from Nest providers, so tools use the same dependency injection, services and repositories as the rest of the codebase.

No request depends on an earlier one. The server keeps no in-process state between requests. State that spans requests is either an explicit high-entropy handle bound to the caller, or an MRTR `requestState` signed with the SDK codec (`createRequestStateCodec`, HMAC-SHA256), bound to the caller and given a TTL. Any instance can serve any request, including the second round of an MRTR exchange.

The application attaches the SDK's Origin and Host validation hooks to `/mcp`, with allowed values from configuration and no wildcard. Results that depend on the caller are marked `cacheScope: "private"`; `"public"` is used only when every caller receives the same result.

Tools follow one contract: a title, a description, a Zod input schema, an `outputSchema`, and a result with `structuredContent` plus a text block. Names are `<domain>.<verb>`, registration order is fixed, and `readOnlyHint`/`destructiveHint` annotations match what the tool does. A business failure returns a result with `isError: true` and a safe message. A protocol failure is a JSON-RPC error. Server-to-client input goes only through MRTR, and a destructive tool confirms through MRTR before it acts.

The template does not implement stdio, sessions, a GET stream, sampling, roots, the logging RPC, dynamic client registration, HTTP+SSE or SSE resumability. It does not implement the Tasks extension or `subscriptions/listen` in this version (see Non-Goals).

## Requirements

```yaml
functional_requirements:
  - id: MCP-FR-0001
    title: Single stateless MCP endpoint
    rationale: One endpoint with no session state lets any instance serve any request behind a round-robin load balancer.
    statement: The server MUST expose MCP only at POST /mcp, MUST NOT issue or read Mcp-Session-Id, and MUST answer GET and DELETE on /mcp with 405.
    acceptance:
      - A tools/call without any earlier request on the connection succeeds.
      - GET /mcp and DELETE /mcp return 405.
      - No response carries an Mcp-Session-Id header.
    status: proposed

  - id: MCP-FR-0002
    title: Protocol handled by the SDK at a pinned revision
    rationale: Hand-written protocol code drifts from the spec; the SDK tracks it.
    statement: The server MUST serve spec revision 2026-07-28 through @modelcontextprotocol/server major version 2, and MUST NOT parse JSON-RPC or check MCP headers in application code.
    acceptance:
      - server/discover lists 2026-07-28 in supportedVersions.
      - A request whose MCP-Protocol-Version header differs from its _meta protocolVersion is rejected with 400 and error -32020.
      - A test asserts the installed SDK major version is 2 and fails on any other major, so an upgrade cannot land without changing this ADR.
    status: proposed

  - id: MCP-FR-0003
    title: Tool contract
    rationale: Clients and models rely on schemas, stable names and honest annotations to call tools correctly.
    statement: Every tool MUST declare a title, a description, a Zod input schema and an outputSchema, MUST return structuredContent plus a text block, MUST be named <domain>.<verb>, and MUST return business failures as isError results.
    acceptance:
      - A test enumerates tools/list and fails if any tool lacks title, description, inputSchema or outputSchema.
      - tools/list returns tools in the same order on every call.
      - A tool whose service raises a business error returns isError true with no stack trace or upstream body in the content.
    status: proposed

  - id: MCP-FR-0004
    title: Server-to-client input only through MRTR
    rationale: The 2026-07-28 revision removed server-initiated requests; MRTR is the only path that works statelessly.
    statement: A tool that needs input from the user MUST return input_required with inputRequests and a signed requestState, and a destructive tool MUST confirm through MRTR before it changes data.
    acceptance:
      - The first call to a destructive tool returns resultType input_required and changes no data.
      - The retry with an accepting inputResponses and the echoed requestState performs the change.
    status: proposed

non_functional_requirements:
  - id: MCP-NFR-SEC-0001
    kind: nfr
    category: security
    title: Origin and Host validation on /mcp
    rationale: Without it, a web page can reach a server on a private network or localhost through DNS rebinding.
    statement: Requests to /mcp with an Origin or Host outside the configured allowlist MUST be rejected with 403, and the allowlist MUST NOT accept a wildcard.
    failure_modes:
      - threat: DNS rebinding from a malicious page to a server on localhost or a private network
        invalidation: Send POST /mcp with Origin https://evil.example and Host rebound.example; the request must return 403.
        verified_by: integration-test
      - threat: A deployment configures the allowlist as "*" and disables the check
        invalidation: Start the app with MCP_ALLOWED_ORIGINS set to "*"; configuration validation must fail at boot.
        verified_by: unit-test
    acceptance:
      - A disallowed Origin returns 403 and never reaches a tool.
      - A wildcard value fails configuration validation.
    requires_verification: [integration-test, unit-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [api-design]
    status: proposed
    scope: repo
    local_only: true
    justification: MCP-specific transport rule from the 2026-07-28 Streamable HTTP section.

  - id: MCP-NFR-SEC-0002
    kind: nfr
    category: security
    title: Caller-dependent results are never publicly cacheable
    rationale: The tool list is filtered by the caller's scopes, so a shared cache could serve one caller's list or data to another.
    statement: Any list or read result that depends on the caller MUST carry cacheScope "private"; "public" MUST be used only when every caller receives the same result.
    failure_modes:
      - threat: A gateway caches a scope-filtered tools/list marked public and serves it to a caller with fewer scopes
        invalidation: Call tools/list as two callers with different scopes; both results must carry cacheScope private.
        verified_by: integration-test
      - threat: A resource that returns user data is marked public
        invalidation: Read each registered resource as two different callers; any result that differs between them must be private.
        verified_by: integration-test
    acceptance:
      - tools/list results carry cacheScope private whenever tool visibility depends on scopes.
      - Every resource marked public returns identical content for two different callers.
    requires_verification: [integration-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [api-design]
    status: proposed
    scope: repo
    local_only: true
    justification: The cacheScope field is new in 2026-07-28.

  - id: MCP-NFR-SEC-0003
    kind: nfr
    category: security
    title: MRTR requestState integrity
    rationale: requestState travels through the client and is attacker-controlled input.
    statement: The server MUST reject a requestState that fails signature verification, has expired, or was minted for a different caller or a different original request.
    failure_modes:
      - threat: The client edits requestState to change the target of a destructive action
        invalidation: Flip one byte of requestState on the retry; the call must be rejected and no data changed.
        verified_by: integration-test
      - threat: A captured requestState is replayed by another caller
        invalidation: Retry with caller B's token and caller A's requestState; the call must be rejected.
        verified_by: integration-test
      - threat: An old confirmation is replayed after its TTL
        invalidation: Retry after the TTL has passed; the call must be rejected.
        verified_by: unit-test
    acceptance:
      - Tampered, expired and cross-caller requestState values are rejected with no side effect.
    requires_verification: [integration-test, unit-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [api-design]
    status: proposed
    scope: repo
    local_only: true
    justification: The spec requires integrity protection when requestState affects business logic; this makes it testable for the template.

  - id: MCP-NFR-AVAIL-0001
    kind: nfr
    category: availability
    title: Any instance serves any request
    rationale: Horizontal scaling behind a round-robin balancer must not break multi-round flows.
    statement: No request, including the second round of an MRTR exchange, MAY depend on state held in the memory of the instance that served an earlier request.
    failure_modes:
      - threat: An MRTR round two lands on a different instance and fails
        invalidation: Serve round one from handler instance A and round two from a separately constructed instance B; round two must succeed.
        verified_by: integration-test
      - threat: A tool caches per-caller state in a module-level variable
        invalidation: Code review plus a test that runs the same call through two fresh handler instances and compares results.
        verified_by: integration-test
    acceptance:
      - The MRTR round trip passes when each round uses a newly built handler.
    requires_verification: [integration-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [api-design]
    status: proposed
    scope: repo
    local_only: true
    justification: Statelessness is a protocol property of 2026-07-28; the template must prove it holds in its own code.

```

## Failure Modes Prevented

The authoritative threats are the `failure_modes` entries in Requirements.

| Threat | Mechanism | How a reviewer could try to invalidate |
|---|---|---|
| DNS rebinding to a local or private server | MCP-NFR-SEC-0001 | Send a disallowed Origin or Host to POST /mcp |
| Shared cache serving one caller's result to another | MCP-NFR-SEC-0002 | Compare cacheScope across two callers with different scopes |
| Tampered or replayed MRTR confirmation | MCP-NFR-SEC-0003 | Edit, replay across callers, or replay after TTL |
| Multi-round flow breaks across instances | MCP-NFR-AVAIL-0001 | Serve MRTR rounds from two fresh handler instances |

## Verification Plan

Each requirement above is verified by tests tagged with its ID, for example `it('rejects a tampered requestState [MCP-NFR-SEC-0003]')`. CI also runs `@modelcontextprotocol/conformance` for 2026-07-28 against the real chassis, through the fixture server and auth proxy described in Amendment A3, as a required job.

## Amendment A2 (2026-09): scope refusals before dispatch

**Date:** 2026-09. Added by ADR-MCP-0010 A1 (MCP-NFR-SEC-0018), which puts a default-deny scope check in `McpHttpGuard` before the SDK runs any handler.

That check answers in one of two ways, and neither reimplements a protocol check:

- A request for a tool, resource, prompt or completion reference that has a scope entry the token lacks gets `403 insufficient_scope` with the entry's `scope` parameter, the same challenge the SDK itself issues for a tool's scope challenge. This is an authorization failure, not a protocol failure, so the Decision's "a protocol failure is a JSON-RPC error" does not apply to it.
- A request whose target has no scope entry (an unknown tool, a resource URI no entry matches, an unknown prompt or completion reference) or whose method is on no list is sent to a second SDK handler whose server holds nothing (`src/mcp/auth/unlisted-server.ts`). The SDK there produces its own answer: the same JSON-RPC error code, message, HTTP status, framing and header checks it gives for an unknown item on the application server. The guard reads the target from the body only; the SDK still checks `Mcp-Name` and `Mcp-Method` against the body.

One case differs from what the SDK alone would do. A legacy JSON-RPC batch that contains an unlisted message is sent whole to the empty server, so its listed messages also get not-found answers; a batch that contains a message the token lacks scopes for gets the `403` for the whole batch. The 2026-07-28 protocol rejects batches, so this affects only the legacy leg.

**Restatements updated.** The Decision's protocol-ownership sentence (points here).

## Amendment A3 (2026-10): conformance suite made required, through a fixture server and an auth proxy

**Date:** 2026-10. Resolves both Open Questions below, ported from a sibling server built on this template.

Open Question 2 asked how the suite could exercise a server that requires `Authorization` on every request when the conformance CLI (`@modelcontextprotocol/conformance` 0.2.0-alpha.11) has no flag to attach one. Two pieces now carry a credential in front of the real chassis, both test-only and absent from the production build:

- `test/conformance/fixture-server.ts` (run with ts-node only, `npm run conformance:fixture-server`): boots the real `AppModule`/`McpModule`/`McpHttpGuard`/`ScopedRegistrar` and registers the suite's reference "everything"-server fixtures (`test_simple_text`, `test_image_content`, and the rest in `test/conformance/conformance-fixtures.ts`) alongside the template's own tools, through `ConformanceMcpServerFactory` (`test/conformance/conformance-mcp-server.factory.ts`), a NestJS DI `.overrideProvider().useClass()` subclass of `McpServerFactory` whose `register_primitives` override calls `super.register_primitives(registrar)` before adding the fixtures, the seam `McpServerFactory.register_primitives`'s own doc already names for this ("a test harness's test-only fixtures or a test-only probe"). `tsconfig.build.json` excludes `test/` outright, so `dist/main.js` never carries the fixtures; `test/conformance/fixture-isolation.spec.ts` proves the fixture names never reach `src/mcp/tools/tool-scopes.ts`.
- `scripts/conformance-auth-proxy.mjs`: a loopback-only Node HTTP proxy, used only by `npm run conformance`, that injects `Authorization: Bearer <token>` on every request it forwards to the fixture server and passes everything else through unchanged (method, path, every other header including `Host`/`Origin`, and the body), so the server's own DNS-rebinding checks still run against what the suite actually sent.

This resolves Open Question 1 too, on different terms than it originally asked for: the suite is still an alpha release (0.2.0-alpha.11), but a run that exercises the real chassis through a real auth boundary is strong enough evidence to gate merges on, so the CI job (`.github/workflows/ci.yml`'s `conformance` job) drops `continue-on-error` and becomes required. All 20 active-suite scenarios pass (40/40 checks, verified locally 2026-10-06 and in CI).

**Restatements updated.** The Verification Plan sentence above, the Known Residual Risks bullet about the alpha suite, and both Open Questions (closed, see there).

## Non-Goals

- This ADR does NOT decide how callers authenticate or what they may do. Token verification, audience, scopes and the rule that identity comes only from the token belong to a separate auth ADR.
- This ADR does NOT decide how tools call external APIs. The upstream client, its credentials and its retry policy belong to a future ADR.
- This ADR does NOT cover the Tasks extension. SDK 2.2.0 does not implement it; a future ADR adds it when a tool needs long-running work.
- This ADR does NOT cover `subscriptions/listen`. It needs a shared event bus across instances; a future ADR decides the bus.
- This ADR does NOT cover stdio or local servers. The template is remote only.
- This ADR does NOT change database access. Prisma and the repository pattern stay as ADR-MCP-0004 describes.
- This ADR does NOT decide logging. What each MCP request logs is ADR-MCP-0011.

## Trust Boundaries

| Boundary | What crosses | Validation | Attacker-on-left cannot... |
|---|---|---|---|
| Browser or web page ↔ /mcp | HTTP request with Origin and Host | Fastify hooks against the configured allowlist (MCP-NFR-SEC-0001) | Reach the server through DNS rebinding |
| MCP client ↔ /mcp | JSON-RPC body, MCP headers, `_meta` | SDK checks headers against the body and required `_meta` fields | Route one method while executing another; omit the protocol version |
| MCP client ↔ tool (MRTR retry) | `requestState`, `inputResponses` | SDK codec verifies the signature, TTL and caller binding (MCP-NFR-SEC-0003) | Change the target of a confirmed action; replay another caller's confirmation |
| MCP server ↔ shared caches and gateways | Results with `ttlMs` and `cacheScope` | Caller-dependent results marked private (MCP-NFR-SEC-0002) | Receive another caller's cached result |

## Known Residual Risks

- Prompt injection through content a tool returns from an external API or the database. Accepted because the server cannot control how a model reads tool output. Compensating control: tools return data in `structuredContent` and never build instructions from upstream text; the upstream ADR covers the rest.
- A client that ignores `cacheScope` and caches private results itself. Accepted because the server cannot enforce client behaviour. Compensating control: none.
- Loss or leak of `MCP_REQUEST_STATE_KEY` lets an attacker forge confirmations until the key is rotated. Accepted for version 1. Compensating control: the key is a secret in the deployment environment, at least 32 bytes, and the TTL bounds the replay window.
- The conformance suite is an alpha release, so a passing run is weaker evidence than a stable suite would be. Compensating control: the tagged tests above, plus the suite now runs for real against the chassis (Amendment A3) and is required, so a regression blocks the merge rather than only logging a weaker informational signal.

## Rollback Plan

The template is additive and ships no data. A server made from it that must stop serving MCP removes `McpModule` from `AppModule` and redeploys; the health endpoints keep running. No database state depends on MCP requests, because MRTR state lives in the signed `requestState`, not on the server.

## Consequences

**Positive:**
- Servers scale horizontally with no session store.
- Protocol changes arrive through SDK upgrades instead of application code.
- The tool contract gives every server the same shape for schemas, errors and confirmations.

**Negative:**
- A spec or SDK major upgrade needs an ADR change before it lands (accepted: the protocol is the product's contract).
- The SDK has no Fastify auth adapter, so the application wires token checks itself (mitigation: the auth ADR).
- Long-running work has no standard path until the Tasks extension is added (accepted for version 1).

**Neutral:**
- REST controllers and the OpenAPI generator leave the template; MCP describes its interface through `tools/list`.

## Alternatives Considered

### Hand-written JSON-RPC over Fastify routes

Full control over request handling and no SDK dependency. Rejected because the 2026-07-28 revision adds header rules, error code ranges, caching fields, MRTR and discovery, and every future revision would need the same work again. The SDK is maintained by the spec authors and already enforces these rules; reimplementing them is the anti-pattern this org avoids.

### The SDK's standalone Fastify app (`createMcpFastifyApp`)

Fewer lines and DNS rebinding protection set up by default. Rejected because it creates a second Fastify instance next to the one NestJS owns, so the MCP route would lose the shared configuration, health checks, rate limiting, logging and dependency injection. The template attaches the same validation hooks to the NestJS instance instead.

### A stateful server with sessions

Simpler MRTR handling, because state could live in memory. Rejected because the 2026-07-28 revision removed protocol sessions, and a stateful server would need sticky routing or a shared session store.

## Open Questions

- Q: When does the conformance job become required? Owner: @hpartidas. **RESOLVED by Amendment A3 (2026-10):** required now, ahead of the original criterion (the first stable release of `@modelcontextprotocol/conformance`), because the job gained a documented way to carry a credential (below) and now exercises the real chassis, not a stub.
- Q: The `conformance server` CLI (0.2.0-alpha.11, checked via `--help`) has no flag to attach a bearer token and no `auth` suite for server mode, so every scenario against this server fails with 401 (verified locally 2026-09-29: 1/39 checks pass, the unauthenticated-request half of `dns-rebinding-protection`). The job stays non-required and CI-informational only until the suite can carry a credential. Owner: @hpartidas. **RESOLVED by Amendment A3 (2026-10):** a documented way, the auth proxy in front of the conformance fixture server.

## References

- [MCP specification 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28)
- [Changelog for 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- [Streamable HTTP transport](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)
- [Multi round-trip requests](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr)
- [TypeScript SDK migration guide for 2026-07-28](https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28)
- [MCP conformance suite](https://github.com/modelcontextprotocol/conformance)
- [ADR-MCP-0004: Use Prisma for database access](./adr-mcp-0004-use-prisma-for-database.md)
- Research notes: vault `references/2026-09-29-mcp-2026-07-28-server-template-requirements.md` and `references/2026-09-29-mcp-typescript-sdk-v2-findings.md`

## Adversarial Review

### Drafting-time review (2026-09-29), author-played, with known limitations

- **SR**: Can a caller reach a tool with a forged Origin? MCP-NFR-SEC-0001 rejects it before the SDK handler runs. Status: VALIDATED. `test/mcp/security.e2e.spec.ts` asserts 403 for a disallowed Origin and a disallowed Host; the mechanism (`build_origin_host_hooks` wiring in `src/mcp/mcp.module.ts`) was removed in the working tree and both tests went red (200 instead of 403) before being restored.
- **SA**: Does any path keep state on the instance? MCP-NFR-AVAIL-0001 tests MRTR across two fresh handlers. Status: VALIDATED. `test/mcp/availability.e2e.spec.ts` builds two independent NestJS applications (two separate `createMcpHandler` calls), starts the `widgets.delete` MRTR flow on instance A, and completes it on instance B using only the echoed `requestState`.
- **AIE**: Would the tagged tests go red if the mechanism were removed? Status: VALIDATED for every mechanism with a removable implementation: Origin/Host (see SR row above), `cacheScope` (temporarily forced `tools/list` to `cacheScope: 'public'` via a `cacheHints` override in `McpServerFactory`, the NFR-SEC-0002 test went red), `requestState` signature/bind (removed the `requestState.verify` wiring in `McpServerFactory`, the tamper and cross-caller-replay tests in `test/mcp/tools.widgets.e2e.spec.ts` went red), `requestState` TTL (temporarily set the codec's `ttlSeconds` to an absurdly large value in `RequestStateProvider`, the TTL-expiry unit test in `src/mcp/request-state.provider.spec.ts` went red), audience binding (removed `audience` from the `jwtVerify` call in `JwksTokenVerifier`, both the unit test and `test/mcp/security.e2e.spec.ts`'s wrong-audience test went red), and per-tool scope (removed `scopeChallenge` from `widgets.get`, the missing-scope 403 test went red). Every mechanism was restored immediately after recording the red run; the working tree is clean.

### PR review

- Not started.
