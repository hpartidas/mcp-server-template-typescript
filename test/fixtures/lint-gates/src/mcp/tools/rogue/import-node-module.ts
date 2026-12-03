// Bypass 3: node:module by a static import.
import * as mod from 'node:module';

export const probe: unknown = mod;
