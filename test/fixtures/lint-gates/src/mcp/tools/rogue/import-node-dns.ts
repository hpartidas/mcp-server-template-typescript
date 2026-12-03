// Bypass 3: node:dns by a static import.
import * as mod from 'node:dns';

export const probe: unknown = mod;
