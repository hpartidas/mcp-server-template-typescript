---
title: Stateless JWT verification as an OAuth resource server
status: Proposed
type: decision
date: 2026-09
domain: authn
amendments:
  - { id: A1, date: 2026-09, summary: RFC 9068 typ check and HTTPS for the issuer and JWKS URLs in production }
owners:
  - hpartidas
---

# ADR-MCP-0009 [Authn]: Stateless JWT verification as an OAuth resource server

## Context

MCP revision 2026-07-28 defines a remote server as an OAuth 2.1 resource server. The server MUST publish Protected Resource Metadata (RFC 9728), MUST validate that each access token was issued for it (RFC 8707 audience), MUST return `401` with a `WWW-Authenticate` challenge that points at its metadata, and MUST NOT accept or pass through tokens issued for anything else. Client registration (CIMD, the deprecated DCR) and the RFC 9207 `iss` response parameter are duties of the client and the authorization server, not of the resource server.

The service template this repo came from verified Supabase-issued JWTs against a fixed Supabase JWKS URL with the fixed audience `authenticated`. That is wrong for MCP in two ways: the audience must be this server's canonical URL, and a template must work with any standards-compliant authorization server, not one vendor. The SDK (`@modelcontextprotocol/server` 2.2.0) provides `verifyBearerToken`, challenge builders and a metadata response helper, but no Fastify adapter, so the application wires them itself.

ADR-MCP-0001 fixes the transport and requires statelessness. This ADR decides how a request proves who sent it. What the caller may then do is ADR-MCP-0010.

## Decision

The server accepts only JWT access tokens issued by one configured authorization server for this server's canonical URL, verified statelessly against that server's JWKS on every request to `/mcp`.

Verification runs in a Fastify `preHandler` on `/mcp`, before the SDK handler, using the SDK's `verifyBearerToken`. It checks, in order: the `Authorization: Bearer` header is present; the signature verifies against a key from `AUTH_JWKS_URL`, selected by `kid`; the algorithm is in an allowlist of asymmetric algorithms (`RS256`, `ES256`); the JWT header `typ` is `at+jwt` (RFC 9068), unless a deployment has recorded an exception for its issuer (amendment A1); `iss` equals `AUTH_ISSUER` exactly; `aud` contains `MCP_RESOURCE_URL` exactly; `exp` and `nbf` hold with at most 60 seconds of clock skew; the subject claim is present and well formed (ADR-MCP-0010 A1, MCP-FR-0011). Any failure returns `401` and the request never reaches a tool. After these checks pass, the tenant gate from ADR-MCP-0010 (MCP-NFR-SEC-0019) runs when `AUTH_TENANT_CLAIM` is set, and returns `403 not_linked` for a token without a valid tenant, still before any tool runs.

The `401` response carries `WWW-Authenticate: Bearer resource_metadata="<MCP_RESOURCE_URL origin>/.well-known/oauth-protected-resource/mcp"` and, when known, the required `scope`. The server serves the metadata document at both `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-protected-resource`, with `resource` set to `MCP_RESOURCE_URL`, `authorization_servers` set to `[AUTH_ISSUER]`, and `scopes_supported` listing every scope a tool declares. The metadata document is hand-built to RFC 9728's required shape rather than through the SDK's `buildOAuthProtectedResourceMetadata`/`oauthMetadataResponse` helpers, because both require a full RFC 8414 Authorization Server metadata object (`authorization_endpoint`, `token_endpoint`, ...) and this template's config only knows the issuer and its JWKS URL, not the authorization server's full metadata.

The JWKS is fetched remotely, cached, and refetched on an unknown `kid` with a cooldown, so key rotation at the authorization server needs no deploy. The server never calls an introspection endpoint and keeps no token state. The verified claims are handed to the SDK as the request's auth context, which is the only place tools read the caller from (ADR-MCP-0010).

Token lifetime is set at the authorization server. This template requires deployments to configure access tokens of 15 minutes or less, because stateless verification cannot revoke a token before it expires.

## Requirements

```yaml
functional_requirements:
  - id: MCP-FR-0005
    title: Protected Resource Metadata
    rationale: MCP clients discover the authorization server from this document; without it they cannot start the OAuth flow.
    statement: The server MUST serve RFC 9728 metadata at /.well-known/oauth-protected-resource/mcp and /.well-known/oauth-protected-resource, with resource equal to MCP_RESOURCE_URL, authorization_servers equal to [AUTH_ISSUER], and scopes_supported covering every declared tool scope.
    acceptance:
      - Both paths return 200 with the same JSON body and no authentication.
      - A test fails if a tool declares a scope missing from scopes_supported.
    status: proposed

  - id: MCP-FR-0006
    title: Bearer challenge on missing or invalid tokens
    rationale: The challenge tells the client where to get a token and which scope to ask for.
    statement: A request to /mcp without a valid token MUST receive 401 with WWW-Authenticate Bearer and a resource_metadata parameter pointing at the metadata document.
    acceptance:
      - No Authorization header returns 401 with resource_metadata in WWW-Authenticate.
      - An expired token returns 401 with error="invalid_token".
    status: proposed

non_functional_requirements:
  - id: MCP-NFR-SEC-0004
    kind: nfr
    category: security
    title: Audience binding
    rationale: A token issued for another resource must not work here, or any service sharing the authorization server can act on this one.
    statement: The server MUST reject any token whose aud does not contain MCP_RESOURCE_URL exactly.
    failure_modes:
      - threat: A token minted for another resource on the same authorization server is replayed against this server
        invalidation: Sign a token with the test key, correct iss, aud set to https://other.example/mcp; POST /mcp must return 401.
        verified_by: integration-test
      - threat: A token with no aud claim is accepted
        invalidation: Sign a valid token without aud; POST /mcp must return 401.
        verified_by: integration-test
      - threat: A prefix or look-alike audience passes a loose comparison
        invalidation: Set aud to MCP_RESOURCE_URL plus "/extra" and to the URL without its path; both must return 401.
        verified_by: unit-test
    acceptance:
      - Only an exact aud match reaches a tool.
    requires_verification: [integration-test, unit-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [authn]
    status: proposed
    scope: repo
    local_only: true
    justification: RFC 8707 audience binding as required by the MCP 2026-07-28 authorization section.

  - id: MCP-NFR-SEC-0005
    kind: nfr
    category: security
    title: Signature, algorithm and issuer checks
    rationale: A token the server did not verify cryptographically, or verified against the wrong issuer, proves nothing.
    statement: The server MUST verify the signature against the configured JWKS, MUST accept only RS256 or ES256, and MUST require iss to equal AUTH_ISSUER exactly.
    failure_modes:
      - threat: alg none or an HMAC algorithm keyed with the public key (algorithm confusion)
        invalidation: Send a token with alg none, and one signed HS256 using the JWKS public key as secret; both must return 401.
        verified_by: unit-test
      - threat: A token signed by a different key or issuer
        invalidation: Sign with a key not in the JWKS, and separately with the right key but iss https://evil.example; both must return 401.
        verified_by: integration-test
      - threat: An expired or not-yet-valid token
        invalidation: Send tokens with exp 2 minutes past and nbf 2 minutes ahead; both must return 401.
        verified_by: unit-test
    acceptance:
      - Every variant above returns 401 and no tool runs.
    requires_verification: [unit-test, integration-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [authn]
    status: proposed
    scope: repo
    local_only: true
    justification: Standard JWT validation made testable for the template.

  - id: MCP-NFR-SEC-0006
    kind: nfr
    category: security
    title: Tokens never leave the verification step
    rationale: The MCP spec forbids token passthrough, and a logged token is a stolen token.
    statement: The caller's access token MUST NOT be forwarded to any upstream API, stored, or written to logs or error responses.
    failure_modes:
      - threat: An upstream client copies the incoming Authorization header
        invalidation: Call upstream.lookup with a token and inspect the stubbed upstream request; it must carry only the upstream client's own credential.
        verified_by: integration-test
      - threat: The token appears in a log line or error body
        invalidation: Send a request with a known token string, force a tool error, and search captured logs and the response for that string; it must not appear.
        verified_by: integration-test
    acceptance:
      - The token string appears in no upstream request, log line or response.
    requires_verification: [integration-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [authn]
    status: proposed
    scope: repo
    local_only: true
    justification: MCP security best practices, token passthrough section; OWASP MCP01.

  - id: MCP-NFR-SEC-0016
    kind: nfr
    category: security
    title: Access token type check
    rationale: An authorization server that signs ID tokens and access tokens with the same keys produces ID tokens that pass every other check; RFC 9068 separates access tokens by their typ header.
    statement: The server MUST reject a token whose JWT header typ is not at+jwt (compared case-insensitively, with or without the application/ prefix). A deployment MAY record an exception only by setting all three of AUTH_REQUIRE_AT_JWT_TYP=false, AUTH_TYP_EXCEPTION_REASON (at least 20 characters) and AUTH_TYP_EXCEPTION_ISSUER equal to AUTH_ISSUER; config validation MUST refuse any other combination, in every environment.
    failure_modes:
      - threat: An ID token, or any other JWT signed by the same issuer for this audience, is accepted as an access token
        invalidation: Sign a token with valid iss, aud and exp but typ JWT; POST /mcp must return 401.
        verified_by: integration-test
      - threat: A token with no typ header is accepted
        invalidation: Sign a valid token without a typ header; POST /mcp must return 401.
        verified_by: unit-test
      - threat: The check is switched off silently
        invalidation: Start with AUTH_REQUIRE_AT_JWT_TYP=false and no AUTH_TYP_EXCEPTION_REASON, then with a reason shorter than 20 characters; config validation must fail at boot both times.
        verified_by: unit-test
      - threat: An exception recorded for one issuer stays in force after the issuer changes
        invalidation: Start with the exception set and AUTH_TYP_EXCEPTION_ISSUER different from AUTH_ISSUER, in NODE_ENV=production and in development; config validation must fail at boot both times.
        verified_by: unit-test
    acceptance:
      - Only tokens with typ at+jwt or application/at+jwt reach a tool while the check is on.
      - An exception requires a written reason of at least 20 characters and names the one issuer it applies to; changing AUTH_ISSUER without updating the exception fails at boot.
      - The reason and issuer are logged once at startup at warn.
    requires_verification: [integration-test, unit-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [authn]
    status: proposed
    scope: repo
    local_only: true
    justification: RFC 9068 section 4 and the owner's MCP auth flow map (touch point 20).

  - id: MCP-NFR-SEC-0017
    kind: nfr
    category: security
    title: HTTPS for the issuer and JWKS in production
    rationale: A JWKS fetched over plain HTTP can be replaced in transit, and then any token signed with the attacker's key verifies.
    statement: In production, config validation MUST fail when AUTH_ISSUER or AUTH_JWKS_URL does not use https.
    failure_modes:
      - threat: A production deployment fetches signing keys over http and an attacker on the path substitutes them
        invalidation: Start with NODE_ENV=production and AUTH_JWKS_URL=http://issuer.example/jwks.json; startup must fail with a config error.
        verified_by: unit-test
    acceptance:
      - Production config with an http issuer or JWKS URL fails validation; http stays allowed outside production (for a local test issuer).
    requires_verification: [unit-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [authn]
    status: proposed
    scope: repo
    local_only: true
    justification: MCP 2026-07-28 authorization security considerations, communication security (HTTPS for all authorization endpoints).
```

## Failure Modes Prevented

The authoritative threats are the `failure_modes` entries in Requirements.

| Threat | Mechanism | How a reviewer could try to invalidate |
|---|---|---|
| Token for another resource accepted | MCP-NFR-SEC-0004 | Replay a token with a different or missing aud |
| Forged or confused-algorithm token | MCP-NFR-SEC-0005 | Send alg none, HS256 with the public key, or a foreign key |
| Token passthrough or token in logs | MCP-NFR-SEC-0006 | Inspect the upstream request and captured logs for the token |
| ID token or other JWT accepted as an access token | MCP-NFR-SEC-0016 | Send a token with typ JWT or no typ |
| Signing keys replaced in transit | MCP-NFR-SEC-0017 | Start production with an http JWKS URL |

## Verification Plan

Each requirement is verified by tests tagged with its ID. Tests sign tokens with a local test key pair and serve a local JWKS, so no test depends on a real authorization server. The conformance suite's auth scenarios run against the server in CI as a non-required job.

## Amendment A1 (2026-09): token type and HTTPS

**Date:** 2026-09. Found by an audit of the template against the MCP 2026-07-28 authorization specification and the owner's MCP auth flow map (2026-09-30).

**Token type.** The verifier also checks the JWT header `typ`. RFC 9068 section 4 registers `at+jwt` for access tokens so a resource server can tell them from ID tokens and other JWTs signed with the same keys. The value is compared case-insensitively, and `application/at+jwt` is accepted as the same type. Some authorization servers do not set `typ` on access tokens. For those, a deployment records an exception with three settings: `AUTH_REQUIRE_AT_JWT_TYP=false`, `AUTH_TYP_EXCEPTION_REASON` (at least 20 characters) and `AUTH_TYP_EXCEPTION_ISSUER`, which must equal `AUTH_ISSUER`. Config validation refuses any other combination in every environment, so the exception cannot be left on by accident, and it lapses on its own when the deployment moves to another issuer. The server logs the reason and issuer once at startup at `warn`. With the check off, the remaining checks still apply, and the deployment should confirm its authorization server's ID tokens carry a different `aud` or are otherwise rejected.

**HTTPS in production.** The Trust Boundaries table said HTTPS was required for the JWKS outside loopback, but config validation did not enforce it. Config validation now fails in production when `AUTH_ISSUER` or `AUTH_JWKS_URL` is not `https`. Outside production any scheme `z.url()` accepts is allowed, so a local test issuer can run over http; the Trust Boundaries row now states the production-only rule.

**Restatements updated.** The Decision's check list (including where the ADR-MCP-0010 tenant gate runs), the Requirements (MCP-NFR-SEC-0016 and MCP-NFR-SEC-0017 added), the Failure Modes Prevented table, the Non-Goals line on authorization servers (a server without `typ` still works, through a recorded exception), the Trust Boundaries rows for the MCP client and for the JWKS (HTTPS in production, matching MCP-NFR-SEC-0017), the MCP-NFR-SEC-0017 acceptance line, the Known Residual Risks line on token theft, `CLAUDE.md` Auth rules and the README Configuration and Auth sections. The Decision's check list also names the subject check that ADR-MCP-0010 A1 defines.

## Non-Goals

- This ADR does NOT decide what an authenticated caller may do: scopes per tool, caller scoping of data, and identity handling are ADR-MCP-0010.
- This ADR does NOT choose an authorization server. Any server that issues JWT access tokens with `aud` from the RFC 8707 `resource` parameter and publishes a JWKS works.
- This ADR does NOT support opaque tokens or introspection (RFC 7662). A future ADR adds it if a deployment's authorization server cannot issue JWTs.
- This ADR does NOT implement client registration, CIMD or the `iss` response parameter. Those belong to the client and the authorization server.
- This ADR does NOT cover credentials the server uses toward upstream APIs. That is the upstream client, covered by the security ADR.

## Trust Boundaries

| Boundary | What crosses | Validation | Attacker-on-left cannot... |
|---|---|---|---|
| MCP client ↔ /mcp | Bearer access token | preHandler: signature via JWKS, alg allowlist, typ at+jwt (or a recorded per-issuer exception), exact iss and aud, exp/nbf, then the tenant gate when configured (ADR-MCP-0010) | Use a forged token, a token for another resource, or an expired token |
| Server ↔ authorization server JWKS | Public keys over HTTPS | Fixed `AUTH_JWKS_URL` from config, HTTPS required in production (MCP-NFR-SEC-0017) | Inject keys through a caller-supplied URL |
| preHandler ↔ tools | Verified claims as the SDK auth context | Only the preHandler sets it | Present identity to a tool by any other path |

## Known Residual Risks

- A stolen but unexpired token works until it expires. Accepted because stateless verification cannot revoke. Compensating control: access tokens of 15 minutes or less at the authorization server, and HTTPS for the issuer and JWKS in production (MCP-NFR-SEC-0017).
- A compromised authorization server or signing key can mint valid tokens. Accepted; the resource server cannot detect it. Compensating control: none in this template.
- If the JWKS endpoint is unreachable and the cache is empty, every request fails with `401`. Accepted: fail closed. Compensating control: the JWKS cache survives short outages.

## Rollback Plan

Auth is on the request path of every tool call. A defect in verification is fixed forward by a patch release; there is no flag that disables verification, by design. Changing the authorization server is a config change (`AUTH_ISSUER`, `AUTH_JWKS_URL`) and a redeploy. No persisted data depends on this ADR.

## Consequences

**Positive:**
- Works with any standards-compliant authorization server without code changes; one that omits `typ` needs a recorded per-issuer exception (amendment A1).
- No database or network call per request beyond a cached JWKS.
- Clients discover everything they need from the metadata document.

**Negative:**
- No revocation before expiry (accepted, see Known Residual Risks).
- The template depends on the authorization server putting the MCP URL in `aud`. Some servers need configuration for RFC 8707 (mitigation: README documents it).

**Neutral:**
- The Supabase-specific verifier and the static API key guards from the service template are removed.

## Alternatives Considered

### Token introspection at the authorization server (RFC 7662)

The managed option: the authorization server answers "is this token active" on every request. It gives immediate revocation and works with opaque tokens. Rejected for version 1 because it adds a network call and a hard runtime dependency to every tool call, and ADR-MCP-0001 requires any instance to serve any request without shared state. The vendor guarantee forfeited is revocation before expiry; the compensating control is the 15-minute lifetime. This remains the path if a deployment needs revocation, through a future ADR.

### Keep the Supabase verifier from the service template

Proven code with a live JWKS. Rejected because its audience is the fixed string `authenticated`, which fails MCP audience binding, and it ties every server made from the template to one vendor.

### Put an API gateway in front to verify tokens

Moves verification out of the application. Rejected for the template because it hides a MUST of the spec in infrastructure the template does not ship, and the SDK's auth context would then be built from unverified headers.

## Open Questions

- Q: Should the algorithm allowlist be configurable per deployment (for example EdDSA)? Owner: @hpartidas. Resolve by: the first authorization server that needs it.
- (Answered 2026-09-29) Does the conformance suite's server-mode auth scenario cover resource-server behaviour (audience, challenges), or only client and authorization server flows? No: the `conformance server` CLI (0.2.0-alpha.11, checked via `--help`) has no flag to attach a bearer token and no auth suite for server mode. Against this server every scenario fails with 401 except the unauthenticated-request half of `dns-rebinding-protection` (1 of 39 checks passes). See ADR-MCP-0001 Open Questions and ADR-MCP-0013 MCP-NFR-SEC-0015 for the corrected CI description.

## References

- [MCP 2026-07-28 Authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
- [MCP 2026-07-28 Authorization Security Considerations](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations)
- [RFC 9728 OAuth 2.0 Protected Resource Metadata](https://www.rfc-editor.org/rfc/rfc9728)
- [RFC 8707 Resource Indicators for OAuth 2.0](https://www.rfc-editor.org/rfc/rfc8707)
- [RFC 6750 Bearer Token Usage](https://www.rfc-editor.org/rfc/rfc6750)
- [ADR-MCP-0001: Stateless MCP server on Streamable HTTP](./adr-mcp-0001-stateless-mcp-server-streamable-http.md)
- [ADR-MCP-0010: Caller identity from the token and per-tool scopes](./adr-mcp-0010-caller-identity-and-scopes.md)

## Adversarial Review

### Drafting-time review (2026-09-29), author-played, with known limitations

- **SR**: Can algorithm confusion pass? MCP-NFR-SEC-0005 lists alg none and HS256-with-public-key as failing tests. Status: AUTHOR-CLAIMED
- **SA**: Is revocation needed? Accepted as a residual with a 15-minute lifetime; introspection stays the documented alternative. Status: AUTHOR-CLAIMED
- **AIE**: Each failure mode names the exact token that must fail, so a removed check turns a named test red. Status: PENDING-VERIFICATION

### PR review

- Not started.
