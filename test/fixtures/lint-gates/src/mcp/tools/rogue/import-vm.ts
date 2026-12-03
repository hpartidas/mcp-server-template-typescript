// Bypass 3: vm by a static import.
import * as mod from 'vm';

export const probe: unknown = mod;
