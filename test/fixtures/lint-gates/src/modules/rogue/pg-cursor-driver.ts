// Bypass 1: any pg- driver package.
import * as mod from 'pg-cursor';

export const probe: unknown = mod;
