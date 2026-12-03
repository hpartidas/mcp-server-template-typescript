// Bypass 3: node:http2 by a static import.
import * as mod from 'node:http2';

export const probe: unknown = mod;
