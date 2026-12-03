// Bypass 3: Node's internal TLS alias.
import * as mod from '_tls_wrap';

export const probe: unknown = mod;
