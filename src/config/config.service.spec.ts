import { ConfigService } from './config.service';

const ENV_KEYS = [
  'NODE_ENV',
  'PORT',
  'HOST',
  'DATABASE_URL',
  'DIRECT_DATABASE_URL',
  'DATABASE_POOL_MAX',
  'MCP_ALLOWED_ORIGINS',
  'MCP_ALLOWED_HOSTS',
  'MCP_RESOURCE_URL',
  'MCP_MAX_REQUEST_BODY_BYTES',
  'MCP_REQUEST_STATE_KEY',
  'AUTH_ISSUER',
  'AUTH_JWKS_URL',
  'AUTH_REQUIRED_SCOPES',
  'AUTH_REQUIRE_AT_JWT_TYP',
  'AUTH_TYP_EXCEPTION_REASON',
  'AUTH_TYP_EXCEPTION_ISSUER',
  'AUTH_TENANT_CLAIM',
  'UPSTREAM_BASE_URL',
  'UPSTREAM_API_KEY',
  'UPSTREAM_TIMEOUT_MS',
] as const;

describe('ConfigService', () => {
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = {};
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved[key];
      }
    }
  });

  it('parses environment variables into a typed config', () => {
    process.env['NODE_ENV'] = 'development';
    process.env['PORT'] = '4001';
    process.env['MCP_ALLOWED_ORIGINS'] = 'mcp.example.com';
    process.env['AUTH_REQUIRED_SCOPES'] = 'mcp:read';

    const service = new ConfigService();

    expect(service.config.nodeEnv).toBe('development');
    expect(service.config.port).toBe(4001);
    expect(service.config.mcpAllowedOrigins).toEqual(['mcp.example.com']);
    expect(service.config.authRequiredScopes).toEqual(['mcp:read']);
  });

  it('reads HOST, the typ exception settings and AUTH_TENANT_CLAIM from the environment', () => {
    process.env['HOST'] = '0.0.0.0';
    process.env['AUTH_ISSUER'] = 'https://issuer.example.com';
    process.env['AUTH_REQUIRE_AT_JWT_TYP'] = 'false';
    process.env['AUTH_TYP_EXCEPTION_REASON'] =
      'issuer does not set typ on access tokens';
    process.env['AUTH_TYP_EXCEPTION_ISSUER'] = 'https://issuer.example.com';
    process.env['AUTH_TENANT_CLAIM'] = 'org_id';

    const { config } = new ConfigService();

    expect(config.host).toBe('0.0.0.0');
    expect(config.authRequireAtJwtTyp).toBe(false);
    expect(config.authTypExceptionReason).toBe(
      'issuer does not set typ on access tokens'
    );
    expect(config.authTypExceptionIssuer).toBe('https://issuer.example.com');
    expect(config.authTenantClaim).toBe('org_id');
  });

  it('falls back to development defaults when variables are unset', () => {
    const service = new ConfigService();

    expect(service.config.nodeEnv).toBe('development');
    expect(service.config.port).toBe(3000);
  });

  it('throws a descriptive error on invalid configuration', () => {
    process.env['PORT'] = 'not-a-number';

    expect(() => new ConfigService()).toThrow(/Invalid configuration/);
  });
});
