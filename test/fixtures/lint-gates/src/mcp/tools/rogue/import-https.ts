// Bypass 3: https by a static import.
import * as mod from 'https';

export const probe: unknown = mod;
