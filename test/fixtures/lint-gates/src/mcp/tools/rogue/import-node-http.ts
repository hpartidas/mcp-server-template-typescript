// Bypass 3: node:http by a static import.
import * as mod from 'node:http';

export const probe: unknown = mod;
