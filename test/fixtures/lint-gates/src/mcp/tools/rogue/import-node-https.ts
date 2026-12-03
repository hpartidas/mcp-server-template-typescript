// Bypass 3: node:https by a static import.
import * as mod from 'node:https';

export const probe: unknown = mod;
