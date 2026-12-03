// Bypass 3: node:tls by a static import.
import * as mod from 'node:tls';

export const probe: unknown = mod;
