// Bypass 3: node-fetch by a static import.
import * as mod from 'node-fetch';

export const probe: unknown = mod;
