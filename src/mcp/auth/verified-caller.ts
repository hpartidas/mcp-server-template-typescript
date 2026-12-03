import type { AuthInfo } from '@modelcontextprotocol/server';

import { is_verified_caller, type VerifiedCaller } from './jwks-token.verifier';

export {
  is_verified_caller,
  VerifiedCaller,
  VerifiedCallerConstructionError,
  type CallerPrincipalKind,
} from './jwks-token.verifier';

/**
 * ADR-MCP-0010 A1 MCP-FR-0011: the verified caller from the SDK auth
 * context (`ctx.http.authInfo`), or `undefined` when the request carries no
 * caller the auth module built. Reading, not building: a tool gets the
 * caller here and passes it to an upstream client or service unchanged.
 */
export function read_verified_caller(
  authInfo: AuthInfo | undefined
): VerifiedCaller | undefined {
  const candidate: unknown =
    authInfo === undefined
      ? undefined
      : (authInfo as { caller?: unknown }).caller;
  return is_verified_caller(candidate) ? candidate : undefined;
}
