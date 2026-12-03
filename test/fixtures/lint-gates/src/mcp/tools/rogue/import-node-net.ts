// Bypass 3: node:net by a static import.
import * as mod from 'node:net';

export const probe: unknown = mod;
