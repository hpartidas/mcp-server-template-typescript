// Compliant: the JWKS verifier is the one file allowed createRemoteJWKSet.
import { createRemoteJWKSet } from 'jose';

export const keys = createRemoteJWKSet(new URL('https://example.test/jwks'));
