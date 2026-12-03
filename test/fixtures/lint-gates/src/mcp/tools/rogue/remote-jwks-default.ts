// Bypass 3: createRemoteJWKSet reached through jose's default export.
import { default as jose } from 'jose';

export const probe: unknown = jose;
