// Bypass 3: module by a static import.
import * as mod from 'module';

export const probe: unknown = mod;
