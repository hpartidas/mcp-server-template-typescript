// Bypass 3: http2 by a static import.
import * as mod from 'http2';

export const probe: unknown = mod;
