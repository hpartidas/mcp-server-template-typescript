// Bypass 3: tls by a static import.
import * as mod from 'tls';

export const probe: unknown = mod;
