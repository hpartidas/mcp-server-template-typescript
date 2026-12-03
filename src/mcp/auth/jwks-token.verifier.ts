import { Injectable, Logger } from '@nestjs/common';
import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';
import {
  OAuthError,
  OAuthErrorCode,
  type AuthInfo,
  type OAuthTokenVerifier,
} from '@modelcontextprotocol/server';

import { ConfigService } from '@/config/config.service';

import { expand_granted_scopes } from './scope-grammar';

// ADR-MCP-0009 MCP-NFR-SEC-0005: only asymmetric signature algorithms are
// ever accepted. An explicit allowlist (rather than trusting the token's own
// `alg` header) is what stops algorithm-confusion attacks — e.g. a token
// signed `alg: HS256` using an RSA/EC PUBLIC key (which is public, hence
// guessable) as the HMAC secret, or an unsecured `alg: none` token.
const ALLOWED_ALGORITHMS = ['RS256', 'ES256'];

// ADR-MCP-0009 Decision: "exp and nbf hold with at most 60 seconds of clock
// skew" — bounds jose's own exp/nbf checks so a small skew between the
// authorization server and this instance's clock does not cause spurious
// 401s, without opening a window wide enough to matter for security.
const CLOCK_TOLERANCE_SECONDS = 60;

// ADR-MCP-0009 A1 MCP-NFR-SEC-0016 (RFC 9068 section 4). jose compares the
// header case-insensitively and treats `application/at+jwt` as the same
// type, which is exactly the rule the ADR states.
const ACCESS_TOKEN_TYP = 'at+jwt';

// ADR-MCP-0010 A1 MCP-NFR-SEC-0019: the only tenant values accepted.
const TENANT_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Thrown when code outside this module tries to build a
 * {@link VerifiedCaller} at runtime (for example through a cast). */
export class VerifiedCallerConstructionError extends Error {
  constructor() {
    super('VerifiedCaller can only be built by the auth module');
    this.name = 'VerifiedCallerConstructionError';
  }
}

// ADR-MCP-0010 A1 MCP-FR-0011: a subject must be 1 to 255 printable ASCII
// characters (0x21-0x7E). No space, tab or control character, so it cannot
// change when sent as an HTTP header, and two different verified subjects
// can never reach an upstream as the same value.
const SUBJECT_PATTERN = /^[\x21-\x7E]{1,255}$/;

// Intrinsics captured when this module loads. The caller checks below call
// only these copies, so replacing WeakSet.prototype.has/add, Object.freeze,
// Object.hasOwn or Reflect.apply after load changes nothing here. A patch
// made before this module loads, or code that rewrites this module's
// exports, is outside what the module can defend (ADR-MCP-0010 A1,
// Known Residual Risks).
const apply = Reflect.apply;
const freeze = Object.freeze;
const has_own = Object.hasOwn;
// Unbound on purpose: always invoked through `apply` with MINTED as `this`.
// eslint-disable-next-line @typescript-eslint/unbound-method
const weak_set_has = WeakSet.prototype.has;
// eslint-disable-next-line @typescript-eslint/unbound-method
const weak_set_add = WeakSet.prototype.add;

// Module-private: never exported, never stored on the class. The
// constructor refuses any other value, and every instance it builds is
// recorded in MINTED, which is the only thing is_verified_caller trusts.
const MINT_KEY: unique symbol = Symbol('VerifiedCaller.mint');
const MINTED = new WeakSet<object>();

/** `client` when the token has no user (no `sub`, or `sub` equal to
 * `client_id`, or `sub` equal to `azp`; see resolve_actor_type), `user`
 * otherwise. The same function decides the `actor_type` log field, so the
 * two never disagree. */
export type CallerPrincipalKind = 'user' | 'client';

interface VerifiedCallerFields {
  subject: string;
  principal_kind: CallerPrincipalKind;
  scopes: readonly string[];
  tenant?: string;
}

/**
 * ADR-MCP-0010 A1 MCP-FR-0011: the caller as upstream clients receive it.
 * Only this file builds one ({@link mint_verified_caller}), from claims
 * that already passed every verification check.
 *
 * - Compile time: the constructor needs the module-private key and the
 *   declared private `brand` field makes the type nominal, so `new VerifiedCaller(...)` and
 *   a plain object literal both fail to compile anywhere else (see
 *   src/mcp/tools/upstream/verified-caller.type.spec.ts).
 * - Run time: the class has no static members, and the class, its
 *   prototype and each instance are frozen. {@link is_verified_caller}
 *   checks a module-private WeakSet through intrinsics captured at load,
 *   so a copied object, a prototype trick, a reassigned static, or a
 *   WeakSet or Object.freeze replaced after load does not pass it. Code in
 *   the same process that rewrites this module's exports, or patches
 *   built-ins before it loads, is not defended against.
 *
 * `owner_key` is `<principal_kind>:<subject>`. Rate limiting, owner-scoped
 * rows and requestState binding use it, so a user token and a client
 * (machine) token with the same subject string never share a bucket, a row
 * or a requestState. `tenant` is present only when
 * AUTH_TENANT_CLAIM is set and the claim is valid; the guard refuses the
 * request otherwise.
 */
export class VerifiedCaller {
  // Nominal typing only: a declared private field, never emitted, so a
  // plain object with the same public fields is not assignable.
  declare private readonly brand: never;
  readonly subject: string;
  readonly principal_kind: CallerPrincipalKind;
  readonly owner_key: string;
  readonly scopes: readonly string[];
  readonly tenant?: string;

  constructor(key: typeof MINT_KEY, fields: VerifiedCallerFields) {
    if (key !== MINT_KEY || new.target !== VerifiedCaller) {
      throw new VerifiedCallerConstructionError();
    }
    this.subject = fields.subject;
    this.principal_kind = fields.principal_kind;
    this.owner_key = `${fields.principal_kind}:${fields.subject}`;
    this.scopes = freeze(fields.scopes.slice());
    const tenant = has_own(fields, 'tenant') ? fields.tenant : undefined;
    if (tenant !== undefined) this.tenant = tenant;
    apply(weak_set_add, MINTED, [this]);
    freeze(this);
  }
}
freeze(VerifiedCaller.prototype);
freeze(VerifiedCaller);

/** True only for an instance {@link mint_verified_caller} built. */
export function is_verified_caller(value: unknown): value is VerifiedCaller {
  return (
    typeof value === 'object' &&
    value !== null &&
    apply(weak_set_has, MINTED, [value]) === true
  );
}

/** The only place a VerifiedCaller is built. Not exported. */
function mint_verified_caller(fields: VerifiedCallerFields): VerifiedCaller {
  return new VerifiedCaller(MINT_KEY, fields);
}

/**
 * Generic OAuth 2.1 / JWKS resource-server token verifier (auth ADR,
 * ADR-MCP-0009). Verifies signature, issuer and audience against a
 * configured JWKS endpoint — no coupling to any specific identity provider.
 * `AUTH_ISSUER` / `AUTH_JWKS_URL` name the authorization server; the
 * required audience is this server's own canonical URL (`MCP_RESOURCE_URL`,
 * RFC 8707) — a token minted for a different resource is rejected.
 *
 * Implements the SDK's {@link OAuthTokenVerifier} so it plugs directly into
 * `verifyBearerToken`/`bearerAuthChallengeResponse` (there is no Fastify
 * auth adapter in the SDK — see src/mcp/auth/mcp-http.guard.ts).
 */
@Injectable()
export class JwksTokenVerifier implements OAuthTokenVerifier {
  private readonly keyset: JWTVerifyGetKey;
  private readonly logger = new Logger(JwksTokenVerifier.name);

  constructor(private readonly config: ConfigService) {
    this.keyset = this.create_key_set(new URL(config.config.authJwksUrl));
    const {
      authRequireAtJwtTyp,
      authTypExceptionIssuer,
      authTypExceptionReason,
    } = config.config;
    if (!authRequireAtJwtTyp) {
      // ADR-MCP-0009 A1: the recorded exception is logged once, at startup.
      // Config validation guarantees the issuer and reason are set here.
      this.logger.warn(
        `access token typ check disabled by recorded exception issuer=${String(authTypExceptionIssuer)} reason=${String(authTypExceptionReason)}`
      );
    }
  }

  /** Isolated seam so unit tests can supply a local keyset (real crypto, no network).
   * jose fetches and caches the JWKS itself: a known call with no
   * call.start/call.end lines (ADR-MCP-0011 Known Residual Risks). This file
   * is the only one where eslint.config.mjs allows createRemoteJWKSet. */
  protected create_key_set(url: URL): JWTVerifyGetKey {
    return createRemoteJWKSet(url);
  }

  async verifyAccessToken(token: string): Promise<AuthInfoWithActor> {
    const { authIssuer, mcpResourceUrl, authRequireAtJwtTyp, authTenantClaim } =
      this.config.config;

    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, this.keyset, {
        issuer: authIssuer,
        audience: mcpResourceUrl,
        algorithms: ALLOWED_ALGORITHMS,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        ...(authRequireAtJwtTyp ? { typ: ACCESS_TOKEN_TYP } : {}),
      }));
    } catch {
      // Uniform invalid_token — never leak which check failed
      // (sig/typ/iss/aud/exp).
      throw new OAuthError(
        OAuthErrorCode.InvalidToken,
        'invalid or expired token'
      );
    }

    return to_auth_info(token, payload, mcpResourceUrl, authTenantClaim);
  }
}

/**
 * {@link AuthInfo} plus the ADR-MCP-0011 principal classification
 * (`actorType`) the SDK's own type has no field for. `to_auth_info` always
 * returns this — a strict superset, so every existing `AuthInfo` consumer
 * (the SDK's `verifyBearerToken`, tool handlers reading `ctx.http.authInfo`)
 * keeps working unchanged.
 */
export interface AuthInfoWithActor extends AuthInfo {
  actorType: 'user' | 'machine';
  /** ADR-MCP-0010 A1 MCP-FR-0011: the caller for upstream clients. Read it
   * with `read_verified_caller` (verified-caller.ts). */
  caller: VerifiedCaller;
}

/**
 * Map a verified JWT payload onto the SDK's {@link AuthInfo}.
 *
 * `clientId` is the verified subject, mapped from `sub` first (the
 * resource-owner subject, present on a user-delegated token) and falling
 * back to `client_id`/`azp` (present on a client-credentials-only token
 * with no `sub`). It is logged as `actor_id` (ADR-MCP-0011). Tools and
 * repository queries do not scope by it: they use `caller.owner_key`
 * (`<principal_kind>:<subject>`). `scopes` accepts either the
 * RFC 9068 space-delimited `scope` string or an `scp` array, matching the
 * two conventions issuers commonly use. `actorType` is the ADR-MCP-0011
 * principal classification (see {@link resolve_actor_type}).
 *
 * PRECONDITION: call only after `jwtVerify` has validated signature, issuer,
 * audience and expiry — this function trusts the claims.
 */
function to_auth_info(
  token: string,
  payload: JWTPayload,
  resourceUrl: string,
  tenantClaim: string | undefined
): AuthInfoWithActor {
  const subject = resolve_subject(payload);
  if (subject === undefined) {
    // ADR-MCP-0010 A1 MCP-FR-0011: a token that names nobody, or names
    // someone in a form a header would change, is not a valid token here.
    // Same uniform message as every other verification failure.
    throw new OAuthError(
      OAuthErrorCode.InvalidToken,
      'invalid or expired token'
    );
  }
  const clientId = subject;
  // ADR-MCP-0010 A1 MCP-FR-0011: one derivation for both the log field and
  // the caller's kind.
  const actorType = resolve_actor_type(payload);
  // ADR-MCP-0010 A1 MCP-NFR-SEC-0018: malformed scopes dropped, write
  // implies read in the same domain. The SDK's exact-match requireScopes
  // then sees the expanded set.
  const scopes = expand_granted_scopes(extract_scopes(payload));
  const tenant =
    tenantClaim === undefined
      ? undefined
      : extract_tenant(payload, tenantClaim);

  return {
    token,
    clientId,
    scopes,
    caller: mint_verified_caller({
      subject: clientId,
      principal_kind: actorType === 'machine' ? 'client' : 'user',
      scopes,
      ...(tenant !== undefined ? { tenant } : {}),
    }),
    resource: new URL(resourceUrl),
    actorType,
    // exactOptionalPropertyTypes: only set expiresAt when the claim is
    // actually present — assigning `undefined` explicitly is a type error
    // for an optional `number` field, not the same as omitting it.
    ...(payload.exp !== undefined ? { expiresAt: payload.exp } : {}),
  };
}

/**
 * ADR-MCP-0010 A1 MCP-FR-0011: the subject comes from the first of `sub`,
 * `client_id`, `azp` that is present in the payload. That claim must be a
 * string matching {@link SUBJECT_PATTERN}; a present but invalid claim is
 * never skipped in favour of the next one. `undefined` means the token is
 * refused.
 */
function resolve_subject(payload: JWTPayload): string | undefined {
  for (const claim of SUBJECT_CLAIMS) {
    // A JSON payload has no own property whose value is undefined, so an
    // own property is always "present".
    if (!has_own(payload, claim)) continue;
    const value = payload[claim];
    return typeof value === 'string' && SUBJECT_PATTERN.test(value)
      ? value
      : undefined;
  }
  return undefined;
}

const SUBJECT_CLAIMS: readonly string[] = ['sub', 'client_id', 'azp'];

/** An own string property of the payload, or `undefined`. Inherited
 * values (for example from a polluted Object.prototype) are never read. */
function own_string(payload: JWTPayload, claim: string): string | undefined {
  if (!has_own(payload, claim)) return undefined;
  const value = payload[claim];
  return typeof value === 'string' ? value : undefined;
}

/**
 * The one rule for "this token has no user" (ADR-MCP-0011 A2, ADR-MCP-0010
 * A1 MCP-FR-0011). It decides both the `actor_type` log field and the
 * caller's `principal_kind`. `machine` when the token has no `sub`, or when
 * `sub` equals `client_id`, or when `sub` equals `azp` (each compared on
 * its own, as own string claims); `user` otherwise.
 */
function resolve_actor_type(payload: JWTPayload): 'user' | 'machine' {
  const sub = own_string(payload, 'sub');
  if (sub === undefined) return 'machine';
  if (sub === own_string(payload, 'client_id')) return 'machine';
  if (sub === own_string(payload, 'azp')) return 'machine';
  return 'user';
}

/**
 * ADR-MCP-0010 A1 MCP-NFR-SEC-0019: the tenant is a JSON string matching
 * {@link TENANT_PATTERN}. Any other type (array, number, object, boolean)
 * is refused, never converted. `undefined` means "not linked"; the guard
 * turns that into 403.
 */
function extract_tenant(
  payload: JWTPayload,
  claim: string
): string | undefined {
  // Own properties only: an inherited value (for example from a polluted
  // Object.prototype) never becomes a tenant.
  const value = has_own(payload, claim) ? payload[claim] : undefined;
  return typeof value === 'string' && TENANT_PATTERN.test(value)
    ? value
    : undefined;
}

function extract_scopes(payload: JWTPayload): string[] {
  // When the token has a `scope` claim, it is the only source, even when it
  // is empty or not a string: `scp` is read only when `scope` is absent, so
  // an empty `scope` can never let `scp` add scopes.
  if (has_own(payload, 'scope')) {
    const scope = own_string(payload, 'scope');
    return scope === undefined
      ? []
      : scope.split(' ').filter((s) => s.length > 0);
  }
  const scp = has_own(payload, 'scp') ? payload['scp'] : undefined;
  if (Array.isArray(scp)) {
    return scp.filter((s): s is string => typeof s === 'string');
  }
  return [];
}
