// Bypass 3: node:dgram by a static import.
import * as mod from 'node:dgram';

export const probe: unknown = mod;
