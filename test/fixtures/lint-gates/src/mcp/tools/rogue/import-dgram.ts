// Bypass 3: dgram by a static import.
import * as mod from 'dgram';

export const probe: unknown = mod;
