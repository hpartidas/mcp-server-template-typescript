// Bypass 1: pg-pool opens its own connection.
import * as mod from 'pg-pool';

export const probe: unknown = mod;
