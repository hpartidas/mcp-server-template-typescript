// Bypass 3: node:worker_threads by a static import.
import * as mod from 'node:worker_threads';

export const probe: unknown = mod;
