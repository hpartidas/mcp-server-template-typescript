import {
  generateKeyPair,
  SignJWT,
  type JWTVerifyGetKey,
  type KeyLike,
} from 'jose';

import type { ConfigService } from '@/config/config.service';

import { JwksTokenVerifier, type VerifiedCaller } from './jwks-token.verifier';

/**
 * Test-only fixture (excluded from the build and from coverage). Produces a
 * real {@link VerifiedCaller} the only way one can exist: by signing a token
 * and running it through {@link JwksTokenVerifier}. Tests outside the auth
 * module use this instead of building a caller by hand, which does not
 * compile (ADR-MCP-0010 A1 MCP-FR-0011).
 */
const ISSUER = 'https://fixture-issuer.example.test';
const AUDIENCE = 'https://fixture.example.test/mcp';
const TENANT_CLAIM = 'org_id';

class FixtureVerifier extends JwksTokenVerifier {
  constructor(
    config: ConfigService,
    private readonly publicKey: KeyLike
  ) {
    super(config);
  }
  protected override create_key_set(): JWTVerifyGetKey {
    return () => Promise.resolve(this.publicKey);
  }
}

export interface MintVerifiedCallerOptions {
  /** The `sub` claim. Defaults to `user-a`; `null` omits it. */
  subject?: string | null;
  /** A `client_id` claim. With `subject` equal to it, or with no `sub`,
   * the caller is a `client` (ADR-MCP-0011 machine rule). */
  client_id?: string;
  scope?: string;
  tenant?: string;
  /** Configure AUTH_TENANT_CLAIM even when `tenant` is not set. */
  tenant_claim_configured?: boolean;
}

export async function mint_verified_caller(
  options: MintVerifiedCallerOptions = {}
): Promise<VerifiedCaller> {
  // Null-prototype copy, so a test that pollutes Object.prototype affects
  // only the code under test, not the options read here.
  const opts = Object.assign(
    Object.create(null) as MintVerifiedCallerOptions,
    options
  );
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const config = {
    config: {
      authIssuer: ISSUER,
      authJwksUrl: `${ISSUER}/jwks.json`,
      mcpResourceUrl: AUDIENCE,
      authRequireAtJwtTyp: true,
      ...(opts.tenant !== undefined || opts.tenant_claim_configured === true
        ? { authTenantClaim: TENANT_CLAIM }
        : {}),
    },
  } as unknown as ConfigService;
  const now = Math.floor(Date.now() / 1000);
  const subject = opts.subject === undefined ? 'user-a' : opts.subject;
  const token = await new SignJWT({
    scope: opts.scope ?? '',
    ...(subject !== null ? { sub: subject } : {}),
    ...(opts.client_id !== undefined ? { client_id: opts.client_id } : {}),
    ...(opts.tenant !== undefined ? { [TENANT_CLAIM]: opts.tenant } : {}),
  })
    .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(privateKey);
  const info = await new FixtureVerifier(config, publicKey).verifyAccessToken(
    token
  );
  return info.caller;
}
