/**
 * ADR-MCP-0010 A1 MCP-NFR-SEC-0018: the one scope grammar this server
 * understands, and the one implication it applies.
 *
 * A scope is `<domain>:read` or `<domain>:write`, where the domain is a
 * lower-case ASCII identifier of at most 64 characters. JavaScript's `$`
 * without the `m` flag matches only at the end of the input, so a trailing
 * newline cannot slip through.
 */
export const SCOPE_GRAMMAR = /^[a-z][a-z0-9_-]{0,63}:(read|write)$/;

const WRITE_SUFFIX = ':write';
const READ_SUFFIX = ':read';

/** Thrown at startup when a declared scope does not match
 * {@link SCOPE_GRAMMAR}. A malformed declaration could never be satisfied,
 * because token scopes outside the grammar are ignored. */
export class ScopeDeclarationError extends Error {
  constructor(scope: string, source: string) {
    super(
      `${source} declares scope "${scope}", which does not match ${SCOPE_GRAMMAR.source} (ADR-MCP-0010 MCP-NFR-SEC-0018).`
    );
    this.name = 'ScopeDeclarationError';
  }
}

export function is_valid_scope(scope: string): boolean {
  return SCOPE_GRAMMAR.test(scope);
}

/**
 * Fail at startup on any scope declaration outside the grammar. `source`
 * names where the list came from, for the error message.
 */
export function assert_valid_scope_declarations(
  scopes: readonly string[],
  source: string
): void {
  for (const scope of scopes) {
    if (!is_valid_scope(scope)) {
      throw new ScopeDeclarationError(scope, source);
    }
  }
}

/**
 * The scopes a verified token grants, as the SDK's exact-match
 * `requireScopes` should see them:
 *
 * - token scopes outside {@link SCOPE_GRAMMAR} are dropped (they can never
 *   satisfy a declaration, and dropping them keeps them out of the
 *   implication below);
 * - `<domain>:write` adds `<domain>:read` for the same domain. The domain
 *   is the grammar-checked prefix, so the comparison is byte for byte.
 *
 * Nothing else implies anything. Order is stable (token order, each implied
 * read right after its write) and duplicates are removed.
 */
export function expand_granted_scopes(scopes: readonly string[]): string[] {
  const granted = new Set<string>();
  for (const scope of scopes) {
    if (!is_valid_scope(scope)) continue;
    granted.add(scope);
    if (scope.endsWith(WRITE_SUFFIX)) {
      granted.add(`${scope.slice(0, -WRITE_SUFFIX.length)}${READ_SUFFIX}`);
    }
  }
  return [...granted];
}
