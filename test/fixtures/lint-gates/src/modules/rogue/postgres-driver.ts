// Bypass 1: the postgres driver.
import * as postgres from 'postgres';

export const probe: unknown = postgres;
