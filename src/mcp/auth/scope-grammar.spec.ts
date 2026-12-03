import {
  assert_valid_scope_declarations,
  expand_granted_scopes,
  is_valid_scope,
  ScopeDeclarationError,
} from './scope-grammar';

describe('scope grammar [MCP-NFR-SEC-0018]', () => {
  it.each([
    'widgets:read',
    'widgets:write',
    'a:read',
    'up_stream-2:write',
    `a${'b'.repeat(63)}:read`,
  ])('accepts %s', (scope) => {
    expect(is_valid_scope(scope)).toBe(true);
  });

  it.each([
    'widgets',
    'widgets:x:write',
    'Widgets:write',
    'widgets:WRITE',
    'widgets:write2',
    'widgets:read\n',
    ' widgets:read',
    '1widgets:read',
    '_widgets:read',
    `a${'b'.repeat(64)}:read`,
    ':read',
    '*',
    'admin',
    '',
  ])('rejects %j', (scope) => {
    expect(is_valid_scope(scope)).toBe(false);
  });

  describe('assert_valid_scope_declarations', () => {
    it('passes a list that matches the grammar', () => {
      expect(() =>
        assert_valid_scope_declarations(
          ['widgets:read', 'widgets:write'],
          'test'
        )
      ).not.toThrow();
    });

    it('throws ScopeDeclarationError naming the first malformed scope and its source', () => {
      expect(() =>
        assert_valid_scope_declarations(['widgets:read', 'admin'], 'tools')
      ).toThrow(ScopeDeclarationError);
      expect(() => assert_valid_scope_declarations(['admin'], 'tools')).toThrow(
        /tools declares scope "admin"/
      );
    });
  });

  describe('expand_granted_scopes', () => {
    it('adds <domain>:read after each <domain>:write', () => {
      expect(expand_granted_scopes(['widgets:write'])).toEqual([
        'widgets:write',
        'widgets:read',
      ]);
    });

    it('keeps read scopes as they are and removes duplicates', () => {
      expect(
        expand_granted_scopes(['widgets:read', 'widgets:write', 'widgets:read'])
      ).toEqual(['widgets:read', 'widgets:write']);
    });

    it('compares domains byte for byte (write in one domain never implies read in another)', () => {
      expect(expand_granted_scopes(['other:write'])).toEqual([
        'other:write',
        'other:read',
      ]);
      expect(expand_granted_scopes(['widget:write'])).not.toContain(
        'widgets:read'
      );
    });

    it.each([
      'widgets:x:write',
      'Widgets:write',
      'widgets:WRITE',
      'widgets:write2',
    ])('drops the malformed scope %s and implies nothing from it', (scope) => {
      expect(expand_granted_scopes([scope])).toEqual([]);
    });

    it('returns an empty list for no scopes', () => {
      expect(expand_granted_scopes([])).toEqual([]);
    });
  });
});
