import {
  configSchema,
  DEFAULT_DATABASE_POOL_MAX,
  DEFAULT_DATABASE_STATEMENT_TIMEOUT_MS,
  DEFAULT_HOST,
  DEFAULT_MCP_MAX_REQUEST_BODY_BYTES,
  DEFAULT_UPSTREAM_TIMEOUT_MS,
  DEV_AUTH_ISSUER,
  DEV_AUTH_JWKS_URL,
  DEV_DATABASE_URL,
  DEV_DIRECT_DATABASE_URL,
  DEV_MCP_REQUEST_STATE_KEY,
  DEV_MCP_RESOURCE_URL,
  DEV_UPSTREAM_API_KEY,
  DEV_UPSTREAM_BASE_URL,
} from './config.schema';

const PROD_VALID = {
  nodeEnv: 'production',
  port: '8080',
  databaseUrl: 'postgresql://user:pass@db.internal:5432/svc',
  directDatabaseUrl: 'postgresql://user:pass@db.internal:5432/svc?direct=1',
  mcpAllowedOrigins: 'mcp.example.com',
  mcpAllowedHosts: 'mcp.example.com',
  mcpResourceUrl: 'https://mcp.example.com/mcp',
  mcpRequestStateKey: 'a-real-production-secret-that-is-at-least-32-bytes',
  authIssuer: 'https://issuer.example.com',
  authJwksUrl: 'https://issuer.example.com/.well-known/jwks.json',
  upstreamBaseUrl: 'https://upstream.example.com',
  upstreamApiKey: 'real-upstream-key',
  databasePoolMax: '10',
  databaseStatementTimeoutMs: '15000',
};

function issue_paths(input: Record<string, unknown>): string[] {
  const result = configSchema.safeParse(input);
  if (result.success) return [];
  return result.error.issues.map((issue) => issue.path.join('.'));
}

describe('configSchema', () => {
  it('applies development defaults when nothing is set', () => {
    const result = configSchema.parse({});

    expect(result).toMatchObject({
      nodeEnv: 'development',
      port: 3000,
      host: DEFAULT_HOST,
      databaseUrl: DEV_DATABASE_URL,
      directDatabaseUrl: DEV_DIRECT_DATABASE_URL,
      databasePoolMax: DEFAULT_DATABASE_POOL_MAX,
      mcpAllowedOrigins: ['localhost', '127.0.0.1'],
      mcpAllowedHosts: ['localhost', '127.0.0.1'],
      mcpResourceUrl: DEV_MCP_RESOURCE_URL,
      mcpMaxRequestBodyBytes: DEFAULT_MCP_MAX_REQUEST_BODY_BYTES,
      mcpRequestStateKey: DEV_MCP_REQUEST_STATE_KEY,
      authIssuer: DEV_AUTH_ISSUER,
      authJwksUrl: DEV_AUTH_JWKS_URL,
      authRequiredScopes: [],
      authRequireAtJwtTyp: true,
      upstreamBaseUrl: DEV_UPSTREAM_BASE_URL,
      upstreamApiKey: DEV_UPSTREAM_API_KEY,
      upstreamTimeoutMs: DEFAULT_UPSTREAM_TIMEOUT_MS,
    });
  });

  it('skips production-only refinements outside production', () => {
    expect(issue_paths({ nodeEnv: 'test' })).toEqual([]);
  });

  it('accepts a fully-configured production environment', () => {
    expect(issue_paths(PROD_VALID)).toEqual([]);
  });

  it.each([
    ['databaseUrl', DEV_DATABASE_URL],
    ['directDatabaseUrl', DEV_DIRECT_DATABASE_URL],
    ['mcpResourceUrl', DEV_MCP_RESOURCE_URL],
    ['authIssuer', DEV_AUTH_ISSUER],
    ['authJwksUrl', DEV_AUTH_JWKS_URL],
    ['mcpRequestStateKey', DEV_MCP_REQUEST_STATE_KEY],
    ['upstreamBaseUrl', DEV_UPSTREAM_BASE_URL],
    ['upstreamApiKey', DEV_UPSTREAM_API_KEY],
  ])('rejects the dev placeholder for %s in production', (key, placeholder) => {
    const paths = issue_paths({ ...PROD_VALID, [key]: placeholder });
    expect(paths).toContain(key);
  });

  it('rejects an invalid port', () => {
    expect(issue_paths({ port: '-1' })).toContain('port');
  });

  it('coerces DATABASE_POOL_MAX from a string to a positive int', () => {
    expect(configSchema.parse({ databasePoolMax: '6' }).databasePoolMax).toBe(
      6
    );
  });

  it('rejects a non-positive DATABASE_POOL_MAX', () => {
    expect(issue_paths({ databasePoolMax: '0' })).toContain('databasePoolMax');
  });

  describe('MCP_ALLOWED_ORIGINS / MCP_ALLOWED_HOSTS (ADR-MCP-0001 MCP-NFR-SEC-0001)', () => {
    it('parses a comma-separated list, trimming whitespace', () => {
      const result = configSchema.parse({
        mcpAllowedOrigins: ' mcp.example.com , other.example.com ',
      });
      expect(result.mcpAllowedOrigins).toEqual([
        'mcp.example.com',
        'other.example.com',
      ]);
    });

    it('rejects a wildcard origin allowlist, even outside production', () => {
      expect(issue_paths({ mcpAllowedOrigins: '*' })).toContain(
        'mcpAllowedOrigins'
      );
    });

    it('rejects a wildcard host allowlist, even outside production', () => {
      expect(issue_paths({ mcpAllowedHosts: '*' })).toContain(
        'mcpAllowedHosts'
      );
    });

    it('rejects a wildcard mixed into a longer allowlist', () => {
      expect(issue_paths({ mcpAllowedOrigins: 'mcp.example.com,*' })).toContain(
        'mcpAllowedOrigins'
      );
    });

    it('rejects an empty allowlist', () => {
      expect(issue_paths({ mcpAllowedOrigins: '' })).toContain(
        'mcpAllowedOrigins'
      );
    });
  });

  describe('MCP_REQUEST_STATE_KEY (ADR-MCP-0001 MCP-NFR-SEC-0003)', () => {
    it('rejects a key shorter than 32 bytes, even outside production', () => {
      expect(issue_paths({ mcpRequestStateKey: 'too-short' })).toContain(
        'mcpRequestStateKey'
      );
    });

    it('accepts a key of exactly 32 bytes', () => {
      expect(issue_paths({ mcpRequestStateKey: 'a'.repeat(32) })).toEqual([]);
    });
  });

  describe('AUTH_REQUIRED_SCOPES', () => {
    it('defaults to an empty list', () => {
      expect(configSchema.parse({}).authRequiredScopes).toEqual([]);
    });

    it('parses a comma-separated scope list', () => {
      expect(
        configSchema.parse({ authRequiredScopes: 'mcp:read,widgets:read' })
          .authRequiredScopes
      ).toEqual(['mcp:read', 'widgets:read']);
    });

    it.each(['mcp', '*', 'admin', 'Widgets:read', 'widgets:x:write'])(
      'rejects %s, which is outside the scope grammar, in every environment [MCP-NFR-SEC-0018]',
      (scope) => {
        expect(issue_paths({ authRequiredScopes: scope })).toContain(
          'authRequiredScopes'
        );
      }
    );
  });

  describe('HOST', () => {
    it('defaults to loopback', () => {
      expect(configSchema.parse({}).host).toBe('127.0.0.1');
    });

    it('accepts an explicit bind address', () => {
      expect(configSchema.parse({ host: '0.0.0.0' }).host).toBe('0.0.0.0');
    });

    it('rejects an empty HOST', () => {
      expect(issue_paths({ host: '' })).toContain('host');
    });
  });

  describe('typ at+jwt exception [MCP-NFR-SEC-0016]', () => {
    const REASON = 'issuer does not set typ on access tokens';
    const ISSUER = 'https://issuer.example.com';
    const EXCEPTION = {
      authIssuer: ISSUER,
      authRequireAtJwtTyp: 'false',
      authTypExceptionReason: REASON,
      authTypExceptionIssuer: ISSUER,
    };

    it.each(['development', 'test', 'production'])(
      'accepts a complete exception bound to AUTH_ISSUER in %s',
      (nodeEnv) => {
        const input =
          nodeEnv === 'production'
            ? { ...PROD_VALID, ...EXCEPTION }
            : { nodeEnv, ...EXCEPTION };
        const result = configSchema.safeParse(input);
        expect(result.success).toBe(true);
        expect(result.data?.authRequireAtJwtTyp).toBe(false);
      }
    );

    it('rejects a value other than the literal true or false', () => {
      expect(issue_paths({ authRequireAtJwtTyp: 'no' })).toContain(
        'authRequireAtJwtTyp'
      );
    });

    it('parses AUTH_REQUIRE_AT_JWT_TYP=true as the check on', () => {
      expect(
        configSchema.parse({ authRequireAtJwtTyp: 'true' }).authRequireAtJwtTyp
      ).toBe(true);
    });

    it.each(['development', 'production'])(
      'fails in %s when the check is off with no reason',
      (nodeEnv) => {
        const { authTypExceptionReason: _drop, ...rest } = EXCEPTION;
        const base = nodeEnv === 'production' ? PROD_VALID : { nodeEnv };
        expect(issue_paths({ ...base, ...rest })).toContain(
          'authTypExceptionReason'
        );
      }
    );

    it.each(['development', 'production'])(
      'fails in %s when the reason is shorter than 20 characters',
      (nodeEnv) => {
        const base = nodeEnv === 'production' ? PROD_VALID : { nodeEnv };
        expect(
          issue_paths({
            ...base,
            ...EXCEPTION,
            authTypExceptionReason: 'nineteen characters',
          })
        ).toContain('authTypExceptionReason');
      }
    );

    it('does not count surrounding whitespace toward the 20 characters', () => {
      expect(
        issue_paths({
          ...EXCEPTION,
          authTypExceptionReason: `   short reason   ${' '.repeat(10)}`,
        })
      ).toContain('authTypExceptionReason');
    });

    it('accepts a reason of exactly 20 characters', () => {
      expect(
        issue_paths({
          ...EXCEPTION,
          authTypExceptionReason: 'twenty characters!!!',
        })
      ).toEqual([]);
    });

    it.each(['development', 'production'])(
      'fails in %s when AUTH_TYP_EXCEPTION_ISSUER differs from AUTH_ISSUER',
      (nodeEnv) => {
        const base = nodeEnv === 'production' ? PROD_VALID : { nodeEnv };
        expect(
          issue_paths({
            ...base,
            ...EXCEPTION,
            authTypExceptionIssuer: 'https://old-issuer.example.com',
          })
        ).toContain('authTypExceptionIssuer');
      }
    );

    it('fails when the check is off with no exception issuer', () => {
      const { authTypExceptionIssuer: _drop, ...rest } = EXCEPTION;
      expect(issue_paths(rest)).toContain('authTypExceptionIssuer');
    });

    it('fails when the issuer differs only by a trailing slash (exact match)', () => {
      expect(
        issue_paths({ ...EXCEPTION, authTypExceptionIssuer: `${ISSUER}/` })
      ).toContain('authTypExceptionIssuer');
    });

    it.each([
      ['a reason alone', { authTypExceptionReason: REASON }],
      ['an issuer alone', { authTypExceptionIssuer: ISSUER }],
      [
        'a reason and an issuer',
        { authTypExceptionReason: REASON, authTypExceptionIssuer: ISSUER },
      ],
    ])(
      'fails when the check is on but %s is set (partial combination)',
      (_label, partial) => {
        expect(issue_paths({ authIssuer: ISSUER, ...partial })).toContain(
          'authRequireAtJwtTyp'
        );
      }
    );
  });

  describe('AUTH_TENANT_CLAIM [MCP-NFR-SEC-0019]', () => {
    it('is unset by default (single-tenant)', () => {
      expect(configSchema.parse({}).authTenantClaim).toBeUndefined();
    });

    it('accepts a claim name', () => {
      expect(
        configSchema.parse({ authTenantClaim: 'org_id' }).authTenantClaim
      ).toBe('org_id');
    });

    it('rejects an empty claim name', () => {
      expect(issue_paths({ authTenantClaim: '' })).toContain('authTenantClaim');
    });
  });

  describe('AUTH_ISSUER / AUTH_JWKS_URL HTTPS-only in production [MCP-NFR-SEC-0017]', () => {
    it('rejects an http AUTH_JWKS_URL in production', () => {
      expect(
        issue_paths({
          ...PROD_VALID,
          authJwksUrl: 'http://issuer.example/jwks.json',
        })
      ).toContain('authJwksUrl');
    });

    it('rejects an http AUTH_ISSUER in production', () => {
      expect(
        issue_paths({ ...PROD_VALID, authIssuer: 'http://issuer.example.com' })
      ).toContain('authIssuer');
    });

    it('allows loopback http for both outside production', () => {
      expect(
        issue_paths({
          authIssuer: 'http://127.0.0.1:9000',
          authJwksUrl: 'http://127.0.0.1:9000/jwks.json',
        })
      ).toEqual([]);
    });
  });

  it('rejects a malformed AUTH_JWKS_URL', () => {
    expect(issue_paths({ authJwksUrl: 'not-a-url' })).toContain('authJwksUrl');
  });

  it('rejects a malformed MCP_RESOURCE_URL', () => {
    expect(issue_paths({ mcpResourceUrl: 'not-a-url' })).toContain(
      'mcpResourceUrl'
    );
  });

  it('coerces UPSTREAM_TIMEOUT_MS from a string to a positive int', () => {
    expect(
      configSchema.parse({ upstreamTimeoutMs: '1500' }).upstreamTimeoutMs
    ).toBe(1500);
  });

  it('rejects a non-positive UPSTREAM_TIMEOUT_MS', () => {
    expect(issue_paths({ upstreamTimeoutMs: '0' })).toContain(
      'upstreamTimeoutMs'
    );
  });

  describe('DATABASE_URL / DIRECT_DATABASE_URL split [MCP-FR-0009]', () => {
    it('keeps databaseUrl and directDatabaseUrl independently configurable', () => {
      const result = configSchema.parse({
        databaseUrl: 'postgresql://app_role@pooler.example/svc?schema=svc',
        directDatabaseUrl:
          'postgresql://owner_role@direct.example/svc?schema=svc',
      });
      expect(result.databaseUrl).toBe(
        'postgresql://app_role@pooler.example/svc?schema=svc'
      );
      expect(result.directDatabaseUrl).toBe(
        'postgresql://owner_role@direct.example/svc?schema=svc'
      );
    });
  });

  describe('DATABASE_POOL_MAX / DATABASE_STATEMENT_TIMEOUT_MS [MCP-NFR-AVAIL-0002]', () => {
    it('defaults both outside production', () => {
      const result = configSchema.parse({});
      expect(result.databasePoolMax).toBe(DEFAULT_DATABASE_POOL_MAX);
      expect(result.databaseStatementTimeoutMs).toBe(
        DEFAULT_DATABASE_STATEMENT_TIMEOUT_MS
      );
    });

    it('fails production config with no DATABASE_POOL_MAX set', () => {
      const { databasePoolMax: _drop, ...rest } = PROD_VALID;
      expect(issue_paths(rest)).toContain('databasePoolMax');
    });

    it('fails production config with no DATABASE_STATEMENT_TIMEOUT_MS set', () => {
      const { databaseStatementTimeoutMs: _drop, ...rest } = PROD_VALID;
      expect(issue_paths(rest)).toContain('databaseStatementTimeoutMs');
    });

    it('accepts an explicit production value for both', () => {
      expect(issue_paths(PROD_VALID)).toEqual([]);
    });
  });

  describe('UPSTREAM_BASE_URL HTTPS-only in production [MCP-NFR-SEC-0012]', () => {
    it('rejects a plain-HTTP upstream base URL in production', () => {
      expect(
        issue_paths({
          ...PROD_VALID,
          upstreamBaseUrl: 'http://upstream.example.com',
        })
      ).toContain('upstreamBaseUrl');
    });

    it('accepts a plain-HTTP upstream base URL outside production', () => {
      expect(
        issue_paths({ upstreamBaseUrl: 'http://localhost:4000/api' })
      ).toEqual([]);
    });
  });
});
