// Bypass 3: jose's createRemoteJWKSet outside the JWKS verifier.
import { createRemoteJWKSet } from 'jose';

export const keys = createRemoteJWKSet(new URL('https://example.test/jwks'));
