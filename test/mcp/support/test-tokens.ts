import {
  generateKeyPair,
  SignJWT,
  type JWTVerifyGetKey,
  type KeyLike,
} from 'jose';

export interface TestKeyPair {
  publicKey: KeyLike;
  privateKey: KeyLike;
}

/** One ES256 keypair per test file — fast (a few ms), never shared across
 * files, so a test in one file can never accidentally verify against
 * another file's signer. */
export async function generate_test_keypair(): Promise<TestKeyPair> {
  const { publicKey, privateKey } = await generateKeyPair('ES256', {
    extractable: true,
  });
  return { publicKey, privateKey };
}

/** A JWTVerifyGetKey that always resolves to the same static public key —
 * the local-keyset seam JwksTokenVerifier exposes for tests (no network). */
export function static_keyset(publicKey: KeyLike): JWTVerifyGetKey {
  return () => Promise.resolve(publicKey);
}

export interface MintTokenOptions {
  issuer: string;
  audience: string;
  /** Token subject. Defaults to `user-1`; `null` omits the claim. */
  sub?: string | null;
  scope?: string;
  expiresInSeconds?: number;
  /** JWT header typ. Defaults to the RFC 9068 `at+jwt`; `null` omits the
   * header (ADR-MCP-0009 A1 MCP-NFR-SEC-0016). */
  typ?: string | null;
  /** Extra payload claims, for example a tenant claim. */
  claims?: Record<string, unknown>;
}

export async function mint_test_token(
  privateKey: KeyLike,
  opts: MintTokenOptions
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const typ = opts.typ === undefined ? 'at+jwt' : opts.typ;
  const sub = opts.sub === undefined ? 'user-1' : opts.sub;
  let jwt = new SignJWT({ ...opts.claims, scope: opts.scope ?? '' })
    .setProtectedHeader(typ === null ? { alg: 'ES256' } : { alg: 'ES256', typ })
    .setIssuer(opts.issuer)
    .setAudience(opts.audience)
    .setIssuedAt(now)
    .setExpirationTime(now + (opts.expiresInSeconds ?? 3600));
  if (sub !== null) jwt = jwt.setSubject(sub);
  return jwt.sign(privateKey);
}

/** A token signed by a DIFFERENT keypair than the server trusts — used to
 * prove signature verification actually runs (not just issuer/audience
 * string matching). */
export async function mint_foreign_signed_token(
  opts: MintTokenOptions
): Promise<string> {
  const { privateKey } = await generate_test_keypair();
  return mint_test_token(privateKey, opts);
}
