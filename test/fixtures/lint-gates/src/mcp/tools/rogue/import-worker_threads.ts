// Bypass 3: worker_threads by a static import.
import * as mod from 'worker_threads';

export const probe: unknown = mod;
