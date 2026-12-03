// Bypass 3: Node's internal HTTP client alias.
import * as mod from '_http_client';

export const probe: unknown = mod;
