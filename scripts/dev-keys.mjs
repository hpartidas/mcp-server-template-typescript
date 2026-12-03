/**
 * Local development key pair for `npm run dev:token` and the local JWKS
 * server (README "Local development tokens"). Generated on first use into
 * `.dev-keys/` (git-ignored), or into `DEV_KEYS_DIR` when set. These keys
 * sign tokens for the template's development issuer only, which the
 * server refuses in production (config validation), so a production
 * server never accepts a locally minted token.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { exportJWK, generateKeyPair, importJWK } from 'jose';

export const DEV_ISSUER = 'https://dev-issuer.example.test';
export const DEV_RESOURCE_URL = 'http://localhost:3000/mcp';
const ALG = 'ES256';
const KID = 'mcp-server-template-typescript-dev-key';

export function keys_dir() {
  return resolve(process.env['DEV_KEYS_DIR'] ?? '.dev-keys');
}

/** Creates the key pair on first call; later calls reuse it. */
export async function ensure_dev_keys() {
  const dir = keys_dir();
  const private_path = join(dir, 'private.jwk.json');
  const jwks_path = join(dir, 'jwks.json');
  if (!existsSync(private_path) || !existsSync(jwks_path)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const { privateKey, publicKey } = await generateKeyPair(ALG, {
      extractable: true,
    });
    const private_jwk = {
      ...(await exportJWK(privateKey)),
      alg: ALG,
      kid: KID,
    };
    const public_jwk = {
      ...(await exportJWK(publicKey)),
      alg: ALG,
      kid: KID,
      use: 'sig',
    };
    writeFileSync(private_path, JSON.stringify(private_jwk), { mode: 0o600 });
    writeFileSync(jwks_path, JSON.stringify({ keys: [public_jwk] }));
  }
  const private_jwk = JSON.parse(readFileSync(private_path, 'utf8'));
  return {
    private_key: await importJWK(private_jwk, ALG),
    kid: private_jwk.kid,
    alg: ALG,
    jwks_path,
  };
}
