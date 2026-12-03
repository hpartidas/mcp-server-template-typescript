// Bypass 3: node:vm by a static import.
import * as mod from 'node:vm';

export const probe: unknown = mod;
