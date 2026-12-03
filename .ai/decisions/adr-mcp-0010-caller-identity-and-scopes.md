---
title: Caller identity from the token and per-tool scopes
status: Proposed
type: decision
date: 2026-09
domain: authz
amendments:
  - { id: A1, date: 2026-09, summary: Scope hierarchy (write implies read), optional tenant claim, verified caller passed to upstream calls }
owners:
  - hpartidas
---

# ADR-MCP-0010 [Authz]: Caller identity from the token and per-tool scopes

## Context

ADR-MCP-0009 establishes that a request to `/mcp` carries a verified access token. This ADR decides how tools use it: who the caller is, which tools they may call, and which data they may touch.

An MCP server has an input channel a normal API does not: a language model fills the tool arguments. Anything the model reads, including tool output from an external API or a database row another user wrote, can steer what it puts in those arguments. If a tool accepted `userId` as an argument, a prompt injection could make the model pass someone else's id. Request `_meta` is no better: the client sets it, and nothing verifies it. The MCP spec also says the tool set MAY vary by the caller's authorization, which makes scope handling part of the tool contract.

The OWASP MCP Top 10 (beta) lists privilege escalation via scope creep (MCP02) and insufficient authentication and authorization (MCP07). The MCP security best practices require scope minimization.

## Decision

Tools learn who the caller is only from the verified token's claims, never from arguments or `_meta`, and every tool declares the scopes it needs, checked on every call.

The preHandler from ADR-MCP-0009 turns the verified claims into a `Principal { subject, clientId, scopes, tenant? }` (`tenant` added by amendment A1) and passes it through the SDK auth context, together with a `VerifiedCaller { subject, principal_kind, owner_key, scopes, tenant? }` that only the auth module can build (amendment A1). A tool handler receives the principal from that context and passes it to the service it calls. No tool input schema contains an identity field (`userId`, `accountId`, `email`, `ownerId` or similar), and no code reads identity from request `_meta`.

Every tool declares its required scopes at registration using the SDK's scope mechanism. Scopes are named `<domain>:read` or `<domain>:write` (`widgets:read`, `widgets:write`). There are no wildcard or umbrella scopes such as `*` or `admin`. The one scope hierarchy is `<domain>:write` implies `<domain>:read` for the same domain (amendment A1). A scope takes part in it only if it matches `^[a-z][a-z0-9_-]{0,63}:(read|write)$` exactly, so a scope with a second colon, upper-case letters or any other suffix implies nothing. Token scopes outside that grammar are ignored: they neither grant nor imply anything. An entry outside the grammar in `AUTH_REQUIRED_SCOPES` or in the per-tool and per-resource scope maps (`TOOL_SCOPES`, `RESOURCE_SCOPES`) fails startup (amendment A1). The primary control is a default-deny scope check at dispatch (`src/mcp/auth/dispatch-scope.ts`), run by `McpHttpGuard` on the verified token's scopes after the rate limit and the tenant gate and before the SDK sees the request. It reads the target from the body only (the SDK itself checks the `Mcp-Name` and `Mcp-Method` headers against it). A `tools/call` names a tool; a `resources/read` names a URI, which must equal its own `new URL(uri).href` (the form the SDK looks up), with an exact static URI taking precedence as in the SDK and otherwise the scopes of every template entry it matches required; `resources/list` and `resources/templates/list` need every resource scope; `prompts/get` names a `PROMPT_SCOPES` entry; `completion/complete` names a resource entry's URI or URI template or a prompt (checked here because the SDK gives completion callbacks no caller). When the target has an entry and the token lacks its scopes, the answer is `403 insufficient_scope` with the entry's `scope` parameter. When the target has no entry, or the method is on no list, the request goes to a second SDK handler whose server holds nothing (`src/mcp/auth/unlisted-server.ts`), so the SDK gives its own not-found answer and no application handler runs (ADR-MCP-0001 A2). Protocol and listing methods that read no app data (`initialize`, `ping`, `server/discover`, `tools/list`, `prompts/list` and the initialized and cancelled notifications) go to the application server. Because the check reads the maps, not the server, a handler registered by any path (the SDK prototype, the low-level `setRequestHandler`, a module wrapper around `create`) for a target with no entry is unreachable. Defense in depth: tools, resources and prompts register only through `ScopedRegistrar` (`src/mcp/scope-registration.ts`), which builds each scope challenge from the item's entry, takes a resource's URI or URI template from its entry, refuses a definition that brings its own `scopeChallenge`, returns no SDK handle, and wraps a template's `list` callback with the entry's check, and refuses template completion callbacks, because the SDK calls a completer with no caller, so it could not apply the owner filter (MCP-NFR-SEC-0008); raw `registerTool`/`registerResource`/`registerPrompt`/`tool`/`resource`/`prompt` calls are banned outside that file by an ESLint rule; `McpServerFactory.create` replaces the registration methods on the server instance with ones that throw and checks the server it built (every registration came through the registrar with the challenge and list callback it built, static resources matched by URI, and the registered set equals the maps both ways). Startup builds one server through the same `create`, so a mismatch stops the server. A call through the SDK prototype after `create` returns is not stopped by these; the dispatch check covers it. A call without the required scopes returns `403` with `WWW-Authenticate: Bearer error="insufficient_scope"` and a `scope` parameter listing every scope that tool needs, so the client can request them in one step.

Every repository method that reads or writes user data takes the caller's owner key (`<principal_kind>:<subject>`, amendment A1) as a required parameter and filters by it in the query. A record that exists but belongs to another caller is reported exactly like a record that does not exist, so a caller cannot learn which ids are in use. An argument such as a widget id narrows the query and never replaces the owner filter.

## Requirements

```yaml
functional_requirements:
  - id: MCP-FR-0007
    title: Principal from the verified token
    rationale: A single, verified source of identity keeps every tool from inventing its own.
    statement: Tool handlers MUST obtain the caller only from the Principal in the SDK auth context, built by the ADR-MCP-0009 preHandler from verified claims.
    acceptance:
      - A tool called with a valid token receives a Principal whose subject equals the token's sub.
      - A test fails if any tool handler reads identity from arguments or request _meta.
    status: proposed

  - id: MCP-FR-0008
    title: Every tool declares scopes
    rationale: A tool with no declared scope is callable by any authenticated caller, which is how scope creep starts.
    statement: Every registered tool MUST declare at least one scope of the form <domain>:read or <domain>:write.
    acceptance:
      - A test enumerates registered tools and fails on any tool without a scope or with a scope outside that pattern.
    status: proposed

  - id: MCP-FR-0011
    title: Upstream calls carry the verified caller
    rationale: When an upstream system applies its own per-user rules, it needs to know who the request is for; the server must tell it from the token, never from an argument.
    statement: When a tool calls an upstream system on behalf of the caller, the upstream client MUST receive the caller as a VerifiedCaller (subject, principal_kind, and tenant when configured), a type only the auth module can construct, and MUST send it with the server's own credential, never the caller's token. The subject comes from the first of sub, client_id and azp present in the token, and that claim MUST be a string of 1 to 255 characters in printable ASCII 0x21-0x7E (no whitespace, no control characters); otherwise the token gets 401 invalid_token. principal_kind is decided by the same rule as the ADR-MCP-0011 actor_type log field - client when the token has no sub, or when sub equals client_id or azp, and user otherwise. Rate limiting, owner-scoped rows and requestState binding use the owner key principal_kind colon subject (user:alice, client:alice), so a user token and a client token with the same subject string never share a bucket, a row or a requestState. The example upstream client sends X-Caller-Subject, X-Caller-Kind and, when set, X-Caller-Tenant.
    acceptance:
      - A test calls a tool with a token whose subject is known and asserts the stubbed upstream request names that subject and its principal kind and carries only the upstream client's own credential.
      - Upstream client methods take a VerifiedCaller; a type test (a `@ts-expect-error` case) proves that building one from a plain object or tool argument does not compile.
      - At run time the class has no static members, the class, its prototype and each instance are frozen, and only instances recorded in a module-private WeakSet pass the check, using WeakSet, Object.freeze, Object.hasOwn and Reflect.apply captured when the module loads. Reassigning a static, copying an instance, setting its prototype, or replacing those intrinsics after load does not produce a caller the upstream client accepts. Code that rewrites the module's exports, or patches built-ins before it loads, is a named residual risk.
      - A token whose subject is missing, empty, padded with whitespace, outside printable ASCII or longer than 255 characters gets 401 invalid_token.
      - A machine token with sub equal to client_id gets the owner key client colon subject, so it shares no bucket, row, requestState or X-Caller-Kind value with a human token carrying the same sub.
      - sub=alice and client_id=alice get different owner keys and different rate-limit buckets.
    status: proposed

non_functional_requirements:
  - id: MCP-NFR-SEC-0007
    kind: nfr
    category: security
    title: No identity in tool inputs
    rationale: The model fills tool arguments and can be prompt-injected; the client sets _meta freely. Neither can prove identity.
    statement: No tool input schema MAY contain an identity field or a tenant-like field at any depth, and no code MAY derive the caller or tenant from arguments or _meta. A property name is tenant-like when, split into words at camelCase, PascalCase, snake_case, kebab-case and letter-digit boundaries and compared case-insensitively, one of its words is in this list - tenant, tenants, org, orgs, organization, organizations, organisation, organisations, workspace, workspaces, team, teams, company, companies. Whole words only, so organizer, teamwork, tenancy and orgchart are not tenant-like. The scan reads these JSON Schema keywords at any depth - properties, patternProperties (values, and each key read as a regex), propertyNames (const, enum and pattern, including inside its anyOf, oneOf and allOf), required, dependentRequired, dependencies (keys, array form and schema form), additionalProperties, unevaluatedProperties, items (schema or array), prefixItems, additionalItems, unevaluatedItems, contains, dependentSchemas, anyOf, oneOf, allOf, not, if, then, else, $defs and definitions (so a $ref target inside the same document is read). References are resolved as $ref or $dynamicRef in these forms - a root-relative JSON Pointer, zod's unescaped form (the text after the $defs or definitions pointer segment looked up as one key, so an id may contain a slash or a percent sign), a plain-name anchor matching exactly one $anchor or $dynamicAnchor, and any of these after the root's own $id. A reference the scan cannot resolve, including a remote one, fails the scan (the test fails), never skips the subschema. A schema in which any object other than the root has its own $id fails the scan before anything is read, so no pointer can reach inside a nested resource. A regex is read as its literal fragments, the runs of letters, digits, underscore and hyphen outside escapes such as backslash-d.
    failure_modes:
      - threat: Prompt injection makes the model pass another user's id to a tool that trusts a userId argument
        invalidation: Add a userId field to a tool schema; the schema-scan test tagged with this ID must fail.
        verified_by: unit-test
      - threat: A client sets a user id in request _meta and a tool trusts it
        invalidation: Send a call with _meta containing another user's id; the tool must still act as the token's subject.
        verified_by: integration-test
    acceptance:
      - A test scans every tool input schema, recursively, for identity-like and tenant-like property names and fails on a match, with fixtures for names that must match and names that must not.
      - A call with a spoofed identity in _meta acts only on the verified caller's data.
    requires_verification: [unit-test, integration-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [authz]
    status: proposed
    scope: repo
    local_only: true
    justification: MCP-specific prompt injection path to identity; OWASP MCP07 and LLM01.

  - id: MCP-NFR-SEC-0008
    kind: nfr
    category: security
    title: Caller isolation in data access
    rationale: One caller must never read or change another caller's data, and must not learn which ids exist.
    statement: Every query on user data MUST filter by the caller's owner key (the principal_kind and subject, amendment A1), and a record owned by another caller MUST be reported as not found.
    failure_modes:
      - threat: Caller B reads caller A's widget by guessing its id
        invalidation: Create a widget as A; call widgets.get with its id as B; the result must be the not-found error.
        verified_by: integration-test
      - threat: Caller B deletes caller A's widget
        invalidation: Run the widgets.delete MRTR flow as B on A's widget id; it must return not found and the row must remain.
        verified_by: integration-test
      - threat: Existence leak through a different error for "exists but not yours"
        invalidation: Compare B's error for A's id with B's error for a random unused id; they must be identical.
        verified_by: integration-test
    acceptance:
      - Cross-caller reads and writes fail with the same error as a missing record.
    requires_verification: [integration-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [authz]
    status: proposed
    scope: repo
    local_only: true
    justification: Broken object-level authorization (OWASP API1) in the MCP tool setting.

  - id: MCP-NFR-SEC-0009
    kind: nfr
    category: security
    title: Scope enforcement with no umbrella scopes
    rationale: Scope minimization limits what a leaked or over-granted token can do.
    statement: A call without every scope its tool declares MUST return 403 insufficient_scope listing all required scopes, and no wildcard or umbrella scope MAY grant access.
    failure_modes:
      - threat: A read-only token calls a write tool
        invalidation: Call widgets.delete with a token that has only widgets:read; it must return 403 with scope="widgets:write".
        verified_by: integration-test
      - threat: An umbrella scope grants everything
        invalidation: Call any tool with a token whose scope is "*" or "admin"; it must return 403.
        verified_by: integration-test
    acceptance:
      - Missing scopes return 403 with the full required list in one challenge.
      - Wildcard or umbrella scopes never satisfy a tool's requirement.
    requires_verification: [integration-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [authz]
    status: proposed
    scope: repo
    local_only: true
    justification: MCP scope minimization guidance and OWASP MCP02.
  - id: MCP-NFR-SEC-0018
    kind: nfr
    category: security
    title: Scope hierarchy, write implies read
    rationale: The MCP specification requires servers to account for scope hierarchies where a broader scope implies narrower ones; the SDK compares scopes exactly.
    statement: A token holding <domain>:write MUST satisfy a tool that requires <domain>:read for the same domain, where both scopes match ^[a-z][a-z0-9_-]{0,63}:(read|write)$ exactly and the domain parts are equal byte for byte; no other scope MAY imply another. Token scopes outside the grammar MUST be ignored (they neither grant nor imply anything). An AUTH_REQUIRED_SCOPES, TOOL_SCOPES or RESOURCE_SCOPES entry outside the grammar MUST fail startup, in every environment, because it could never be satisfied; every request MUST pass a default-deny scope check at dispatch, before the SDK runs any handler - tools/call, resources/read, resources/list, resources/templates/list, prompts/get and completion/complete reach the application server only when the tool, normalized URI, reference or prompt maps to an entry in TOOL_SCOPES, RESOURCE_SCOPES or PROMPT_SCOPES whose scopes the token holds; a listed target without the scopes gets 403 insufficient_scope with the entry's scopes; a target with no entry, or a method on no list, goes to an SDK handler whose server holds nothing; a small list of protocol methods that read no app data goes to the application server. Template completion callbacks MUST be refused, because the SDK gives them no caller. As defense in depth, tools, resources and prompts MUST register only through ScopedRegistrar, and McpServerFactory.create MUST fail (and so startup) when the server it built disagrees with the maps.
    failure_modes:
      - threat: A caller granted write is refused a read tool in the same domain and re-prompted for consent
        invalidation: Call a tool requiring widgets:read with a token holding only widgets:write; the call must succeed.
        verified_by: integration-test
      - threat: The hierarchy widens across domains or turns into an umbrella
        invalidation: Call a tool requiring widgets:read with a token holding only other:write; it must return 403.
        verified_by: integration-test
      - threat: A malformed scope is parsed loosely into a matching domain
        invalidation: Call a tool requiring widgets:read with tokens holding only widgets:x:write, Widgets:write, widgets:WRITE and widgets:write2; each must return 403.
        verified_by: unit-test
      - threat: A scope declaration that no token can satisfy locks every caller out without an error
        invalidation: Start with AUTH_REQUIRED_SCOPES=mcp, and separately with Widgets:write in a TOOL_SCOPES entry; startup must fail both times. After create returns, register a tool, a resource template or a prompt with no entry through the SDK prototype, or replace tools/call with setRequestHandler; calling the unlisted tool, URI or prompt through it must return the SDK's own not-found answer with none of the planted data, and calling a listed tool without its scope must return 403 insufficient_scope.
        verified_by: unit-test
    acceptance:
      - write implies read within one domain; nothing else implies anything.
      - Token scopes outside the grammar never appear in the scopes a tool check sees.
      - A request for a listed tool, resource URI, completion reference or prompt without the entry's scopes gets 403 insufficient_scope naming them; a request for one with no entry, or for a method on no list, gets the SDK's own answer from a server that holds nothing, however the application handler was registered.
      - An AUTH_REQUIRED_SCOPES, TOOL_SCOPES or RESOURCE_SCOPES entry outside the grammar fails startup, and so does a server built by create whose registrations disagree with the maps (defense in depth). This is a breaking change for a deployment that set a bare scope such as AUTH_REQUIRED_SCOPES=mcp.
    requires_verification: [integration-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [authz]
    status: proposed
    scope: repo
    local_only: true
    justification: MCP 2026-07-28 authorization, step-up section ("Servers MUST account for scope hierarchies").

  - id: MCP-NFR-SEC-0019
    kind: nfr
    category: security
    title: Tenant from the token when configured
    rationale: A multi-tenant deployment must know which organization a caller belongs to, and that value must come from the authorization server, never from the caller.
    statement: When AUTH_TENANT_CLAIM is set, a token without that claim, with a claim value that is not a JSON string, or with a string not matching ^[A-Za-z0-9_-]{1,64}$, MUST get 403 and no tool runs; tools MUST read the tenant only from the Principal.
    failure_modes:
      - threat: A token with no tenant claim reaches a tool in a multi-tenant deployment
        invalidation: With AUTH_TENANT_CLAIM set, send a valid token without the claim; POST /mcp must return 403 with error not_linked and no tool runs.
        verified_by: integration-test
      - threat: A non-string claim is coerced into a valid-looking tenant
        invalidation: 'Send tokens whose tenant claim is ["victim-org"], 42, {"id": "victim-org"} and true; each must return 403 not_linked.'
        verified_by: unit-test
      - threat: A tenant is taken from an argument or request _meta
        invalidation: Send a valid token for tenant A with tenant B in _meta and in a tool argument named like a tenant; the tool must act for tenant A, and the schema scan must fail on any argument whose name has a word from the MCP-NFR-SEC-0007 list.
        verified_by: integration-test
    acceptance:
      - With the claim configured, tokens without a valid tenant never reach a tool.
      - The 403 carries a JSON body error not_linked and no insufficient_scope challenge, because more scopes would not help.
    requires_verification: [integration-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [authz]
    status: proposed
    scope: repo
    local_only: true
    justification: Needed by the first server built from the template (one organization per caller) and generic enough for any multi-tenant server.
```

## Failure Modes Prevented

The authoritative threats are the `failure_modes` entries in Requirements.

| Threat | Mechanism | How a reviewer could try to invalidate |
|---|---|---|
| Identity injected through arguments or `_meta` | MCP-NFR-SEC-0007 | Add a userId field, or spoof `_meta` |
| Cross-caller read, write or existence leak | MCP-NFR-SEC-0008 | Act on another caller's widget id and compare errors |
| Scope creep or umbrella scopes | MCP-NFR-SEC-0009 | Call a write tool with a read token, or with `*` |
| Scope hierarchy widened, or write refused a read | MCP-NFR-SEC-0018 | Call a read tool with write for the same and for another domain |
| A scope no token can satisfy locks callers out silently | MCP-NFR-SEC-0018 | Start with `AUTH_REQUIRED_SCOPES=mcp` |
| Forged, subject-less or user/client-merged caller reaches an upstream | MCP-FR-0011 | Patch a static, copy an instance, send a token with no subject, compare `sub=alice` with `client_id=alice` |
| Caller without a tenant, or tenant from input | MCP-NFR-SEC-0019 | Omit the tenant claim; put another tenant in `_meta` or an argument |

## Verification Plan

Each requirement is verified by tests tagged with its ID. Caller isolation tests run against the real test database from the persistence ADR, with two principals.

## Amendment A1 (2026-09): scope hierarchy, tenant claim, caller upstream

**Date:** 2026-09. Found by an audit of the template against the MCP 2026-07-28 authorization specification and the owner's MCP auth flow map (2026-09-30).

**Scope hierarchy.** The specification says servers MUST account for scope hierarchies where a broader scope implies narrower ones. The SDK's `requireScopes` compares scopes exactly, so the guard applies one fixed rule before the SDK check: a token holding `<domain>:write` is treated as also holding `<domain>:read` for the same domain. Only scopes matching `^[a-z][a-z0-9_-]{0,63}:(read|write)$` take part, and the two domain parts must be equal byte for byte. No other implication exists, and there are still no umbrella scopes. The `403` challenge keeps listing the scopes the tool declares. Token scopes outside the grammar are ignored: they are dropped before the SDK check, so they neither grant nor imply anything. Because such a scope can never be satisfied, an entry outside the grammar in `AUTH_REQUIRED_SCOPES`, `TOOL_SCOPES` or `RESOURCE_SCOPES` fails startup in every environment. The primary control is a default-deny scope check at dispatch (`src/mcp/auth/dispatch-scope.ts`), run by `McpHttpGuard` on the verified token's scopes after the rate limit and the tenant gate and before the SDK sees the request. It reads the target from the body only (the SDK itself checks the `Mcp-Name` and `Mcp-Method` headers against it). A `tools/call` names a tool; a `resources/read` names a URI, which must equal its own `new URL(uri).href` (the form the SDK looks up), with an exact static URI taking precedence as in the SDK and otherwise the scopes of every template entry it matches required; `resources/list` and `resources/templates/list` need every resource scope; `prompts/get` names a `PROMPT_SCOPES` entry; `completion/complete` names a resource entry's URI or URI template or a prompt (checked here because the SDK gives completion callbacks no caller). When the target has an entry and the token lacks its scopes, the answer is `403 insufficient_scope` with the entry's `scope` parameter. When the target has no entry, or the method is on no list, the request goes to a second SDK handler whose server holds nothing (`src/mcp/auth/unlisted-server.ts`), so the SDK gives its own not-found answer and no application handler runs (ADR-MCP-0001 A2). Protocol and listing methods that read no app data (`initialize`, `ping`, `server/discover`, `tools/list`, `prompts/list` and the initialized and cancelled notifications) go to the application server. Because the check reads the maps, not the server, a handler registered by any path (the SDK prototype, the low-level `setRequestHandler`, a module wrapper around `create`) for a target with no entry is unreachable. Defense in depth: tools, resources and prompts register only through `ScopedRegistrar` (`src/mcp/scope-registration.ts`), which builds each scope challenge from the item's entry, takes a resource's URI or URI template from its entry, refuses a definition that brings its own `scopeChallenge`, returns no SDK handle, and wraps a template's `list` callback with the entry's check, and refuses template completion callbacks, because the SDK calls a completer with no caller, so it could not apply the owner filter (MCP-NFR-SEC-0008); raw `registerTool`/`registerResource`/`registerPrompt`/`tool`/`resource`/`prompt` calls are banned outside that file by an ESLint rule; `McpServerFactory.create` replaces the registration methods on the server instance with ones that throw and checks the server it built (every registration came through the registrar with the challenge and list callback it built, static resources matched by URI, and the registered set equals the maps both ways). Startup builds one server through the same `create`, so a mismatch stops the server. A call through the SDK prototype after `create` returns is not stopped by these; the dispatch check covers it. `scope-registration.spec.ts` tests each failure, including the review probes (hand-written, argument-dependent and token-dependent challenges; registration after `create`; a replaced challenge; an unguarded template list). This breaks a deployment that set a bare scope such as `AUTH_REQUIRED_SCOPES=mcp`; it must move to `<domain>:read` or `<domain>:write`.

**Tenant claim.** A deployment may set `AUTH_TENANT_CLAIM` to the name of the claim that carries the caller's organization. When it is set, the value must be a JSON string (an array, number, object or boolean is refused, never converted) matching `^[A-Za-z0-9_-]{1,64}$`, the guard adds it to the Principal as `tenant`, and a token without a valid value gets HTTP `403` with a JSON body `{"error": "not_linked"}` and no `WWW-Authenticate` scope challenge. Tools read the tenant from the Principal only, and the identity-field schema scan also refuses tenant-like argument names, as MCP-NFR-SEC-0007 defines them (a word from a fixed list, at any depth). When the claim is not set, the server is single-tenant and nothing changes.

**Caller upstream.** The owner's flow map (touch point 21) has the server call its backend with its own credential while naming the caller. The template's example upstream call did not pass the caller at all. MCP-FR-0011 makes the pattern explicit: upstream clients receive the caller as a `VerifiedCaller`, a type only the auth module can construct, so a caller built from arguments does not compile, and send it with the server's own credential. At run time the class has no static members, the class, its prototype and each instance are frozen, and only instances in a module-private `WeakSet` pass the check. The check and the freezing use `WeakSet.prototype.has`/`add`, `Object.freeze`, `Object.hasOwn` and `Reflect.apply` captured when the module loads, so replacing them afterwards has no effect; the tenant and subject claims are read as own properties only. The subject must be 1 to 255 printable ASCII characters (0x21 to 0x7E) taken from the first of `sub`, `client_id` and `azp` present; otherwise the token gets `401 invalid_token`, so no caller names nobody and no subject changes when sent as a header. `principal_kind` comes from the same function as the ADR-MCP-0011 `actor_type` log field: `client` when the token has no `sub` or its `sub` equals `client_id` or `azp`, `user` otherwise. The owner key `<principal_kind>:<subject>` keys rate limiting, owner-scoped rows and `requestState` binding, so a user token and a client token with the same subject string never share a bucket, a row or a `requestState`. The widget owner column is renamed `ownerKey` to match; the migration moves every row stored before this change to `legacy:<old value>`, a namespace no new owner key can produce, so those rows are not reachable until the deployer maps them to `user:` or `client:` (README, Upgrading). ADR-MCP-0008 Amendment A2 records the new rate-limit key. This answers the Open Question on machine clients. The example client sends `X-Caller-Subject`, `X-Caller-Kind` and, when set, `X-Caller-Tenant`.

**Restatements updated.** The Decision's Principal shape and scope paragraph, the Decision's owner-filter paragraph (owner key), the Requirements (MCP-FR-0011, MCP-NFR-SEC-0018 and MCP-NFR-SEC-0019 added; MCP-NFR-SEC-0018 also states the ignored-scope and startup rules; MCP-NFR-SEC-0007 extended to tenant-like fields with the word list), the MCP-NFR-SEC-0019 schema-scan failure mode, the Failure Modes Prevented table, the Non-Goals line on roles, groups and tenants, ADR-MCP-0009's check list (where the tenant gate runs, and the subject check), the MCP-NFR-SEC-0008 statement, the Tool ↔ repository Trust Boundaries row, the Consequences lines on the subject parameter and the owner column, the Open Question on machine clients (answered), the Non-Goals line on the model, the A1 owner-key paragraph (pre-upgrade rows now hold `legacy:<old value>`), the MCP-NFR-SEC-0007 reference rule (fail on an unresolved reference, and on any nested $id before reading), the scope rule in the Decision, MCP-NFR-SEC-0018 and A1 (the dispatch check as the primary control, with listed-but-insufficient and unlisted answers, URI normalization and precedence, and ScopedRegistrar, the refused template completers and the live-server check in create as defense in depth), ADR-MCP-0001 Amendment A2, ADR-MCP-0008 Amendment A2 (rate-limit key and order), `.ai/validation/rules.yml` `tool-in-mcp`, the `eslint.config.mjs` rule comment, ADR-MCP-0005's Amendment and its Examples list, ADR-MCP-0002's Validation line, the `widgets.model.ts` header comment, the Known Residual Risks line on code that rewrites the module, the Rollback Plan (legacy prefix, deploy order and the operator rollback script), ADR-MCP-0008 (Amendment A2, rate-limit key), `prisma/schema.prisma` and a rename migration for the owner column, the widgets service, repository and tool comments, the verifier and guard comments, `CLAUDE.md` Auth rules, `.env.example` and the README Auth, Configuration and Upgrading sections.

The restatement sweep that produced this list was run recursively over the whole repository, excluding `node_modules`, `dist`, `coverage` and `.git`, with the new vocabulary and the identifiers it replaced: `grep -rnE "owner_sub|ownerSub|bare subject|keyed by subject|by subject|token subject|principal's subject|sub=alice|never share|clientId|authInfo\.clientId|code paths only|data migration|no persisted data|ships no data"`, plus a read of the Rollback Plan of every ADR that has one (`grep -l '^## Rollback' .ai/decisions/*.md`: ADR-MCP-0001, 0009, 0010, 0011, 0012, 0013). Reconciled from it in the third review round: ADR-MCP-0008's Decision bullet on the `/mcp` throttler key, `.ai/standards/typescript/architecture.md` rule 4, this ADR's Rollback Plan, and the tool-scope startup claim (in round 3 it described the declared list and a CI parity test; round 5 replaced both with the registration check above). Kept on purpose: the first migration `20260929190539_add_widget_owner_sub` (applied history, never edited); the rename migration, the rollback script and the README Upgrading note (they name the old column on purpose); `CLAUDE.md`'s "never the bare subject" (states the rule); `clientId` where it is the SDK `AuthInfo` field (the Principal shape above, the verifier's mapping, the `actor_id` log field of ADR-MCP-0011 and the tenant-gate warn line), which is still the verified subject and keys nothing; the identity-field pattern in the schema scan; test names and fixtures that describe tokens by their `sub`; "token subject" where it means the `sub` claim itself; and the Rollback Plans of ADR-MCP-0001, 0009, 0011 and 0013, which remain true (no persisted data depends on them), and of ADR-MCP-0012, whose forward-only rule the operator rollback script does not change. `CHANGELOG.md` is inside the searched scope and has no hits; semantic-release generates it.

## Non-Goals

- This ADR does NOT decide how tokens are verified. That is ADR-MCP-0009.
- This ADR does NOT define roles or groups. Scopes, the token subject with its principal kind and, when configured, one tenant claim (amendment A1) are the whole model; a future ADR adds roles if a server needs them.
- This ADR does NOT decide whether `tools/list` hides tools the caller cannot call. See Open Questions.
- This ADR does NOT cover what an upstream API lets the server's own credentials do. That is the security ADR.

## Trust Boundaries

| Boundary | What crosses | Validation | Attacker-on-left cannot... |
|---|---|---|---|
| Model ↔ tool arguments | Arguments filled by the model | Strict Zod schema with no identity fields | Choose whose data a tool acts on |
| MCP client ↔ request `_meta` | Client-set metadata | Never read for identity | Impersonate a user through `_meta` |
| Tool ↔ repository | Caller owner key plus narrowing arguments | Required owner filter in every user-data query | Read or change another caller's rows |

## Known Residual Risks

- A tool whose purpose is to act across users (an admin tool) does not fit this model. Accepted: the template ships none, and adding one needs its own ADR.
- A prompt injection can still make the model misuse the caller's own permissions within their own data (excessive agency, OWASP LLM03). Compensating control: MRTR confirmation for destructive tools (ADR-MCP-0001) and narrow scopes.
- The authorization server decides which scopes a user may receive. A misconfigured authorization server can over-grant. Compensating control: none in this template.
- A method handler replaced with the low-level `setRequestHandler` (`tools/call`, `resources/read`, `prompts/get`) after `create` runs for every request the maps allow: the dispatch check decides which targets and scopes reach the application server, not which handler serves them there. Accepted: the lint rule bans raw registration, `create` checks the server it built, and replacing a handler after `create` needs a source change in the module that wires the handler.
- The dispatch check decides who may call; it does not inspect responses. A resource template planted after `create` (through the SDK prototype) with a `list` callback would add its entries to `resources/list` for a caller who holds every resource scope. Accepted: the live-server check in `create` catches a template registered there, the lint rule bans the raw call, and planting after `create` needs a source change in the module that wires the handler.
- The runtime `VerifiedCaller` guarantee holds against code that uses the module as published. Code running in the same process that rewrites the auth module's exports (for example through `require` in CommonJS), or patches built-ins before the module loads, can accept a forged caller. Accepted: a type or a module cannot defend against code that can already rewrite it. Compensating control: dependency review and the CI supply-chain gates (ADR-MCP-0013).

## Rollback Plan

A defect in the code paths is fixed forward by a patch. Amendment A1 also changes data: migration `20260930120000_rename_widget_owner_key` renames the owner column `ownerSub` to `ownerKey` and prefixes every existing value with `legacy:`, so pre-upgrade rows are unreachable until the deployer maps them to `user:` or `client:` (README, Upgrading). Deploy it with no rolling deploy: stop the old code, migrate, map, start the new code. To roll code back past A1, stop the new code and run the operator script `prisma/rollback/20260930120000_rename_widget_owner_key.down.sql`, which strips the one prefix each row carries (`legacy:`, `user:` or `client:`), renames the column and index back, and deletes the migration's `_prisma_migrations` row; then start the old code. The script is not a Prisma migration, so ADR-MCP-0012's forward-only migrations are unchanged. After a rollback, a user and a client with the same subject string share rows again, as they did before A1.

## Consequences

**Positive:**
- A prompt injection cannot redirect a tool to another user's data.
- Scope checks are declared next to the tool and tested for every tool.

**Negative:**
- Every repository method needs the owner key parameter (accepted: that is the point).
- Clients must request the right scopes; a missing scope is a `403` round trip (mitigation: the challenge lists every scope at once).

**Neutral:**
- User tables carry an owner column set from the caller's owner key (`<principal_kind>:<subject>`, amendment A1).

## Alternatives Considered

### Pass the user id as a tool argument and validate it against the token

The model would still see and fill an identity field, and every tool would need to repeat the comparison. One missed comparison is a cross-user bug. Rejected: removing the field removes the whole class.

### Enforce isolation with Postgres row level security

The database would enforce the owner filter even if code forgot it. Rejected for version 1 because the server connects with one app role, so RLS would need the subject set per transaction (`set_config`), which Prisma with a pooled connection does not support cleanly. The persistence ADR can revisit it; the owner filter plus caller-isolation tests are the control now.

### Umbrella scopes for simplicity

One `mcp` scope for everything is easier to configure. Rejected: it defeats scope minimization, and one leaked token then grants every tool.

## Open Questions

- Q: Should `tools/list` show only the tools the caller's scopes allow? It reduces model confusion but depends on SDK support for per-request tool lists. Owner: @hpartidas. Resolve by: checking the SDK during the build.
- (Answered 2026-09-30 by amendment A1) Which claim carries the subject for machine clients (client credentials tokens with no user)? The first of `sub`, `client_id` and `azp` present; the caller's `principal_kind` is `client` when there is no `sub` or `sub` equals `client_id` or `azp`, and the owner key keeps machine and user rows apart.

## References

- [MCP 2026-07-28 Tools, security considerations](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
- [MCP Security Best Practices, scope minimization](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices)
- [OWASP MCP Top 10 (beta)](https://owasp.org/www-project-mcp-top-10/)
- [ADR-MCP-0001: Stateless MCP server on Streamable HTTP](./adr-mcp-0001-stateless-mcp-server-streamable-http.md)
- [ADR-MCP-0009: Stateless JWT verification as an OAuth resource server](./adr-mcp-0009-stateless-jwt-resource-server.md)

## Adversarial Review

### Drafting-time review (2026-09-29), author-played, with known limitations

- **SR**: Can a model-filled argument select another user? No identity field exists, and the schema scan fails if one is added. Status: AUTHOR-CLAIMED
- **DBA**: Is the owner filter enforced or just conventional? Enforced by required parameters and caller-isolation tests; RLS deferred. Status: AUTHOR-CLAIMED
- **AIE**: Would removing the owner filter turn a test red? MCP-NFR-SEC-0008 compares rows after a cross-caller delete. Status: PENDING-VERIFICATION

### PR review

- Not started.
