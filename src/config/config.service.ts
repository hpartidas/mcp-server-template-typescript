import 'dotenv/config';
import { Injectable } from '@nestjs/common';
import { configSchema, type Config } from './config.schema';

@Injectable()
export class ConfigService {
  private readonly _config: Config;

  constructor() {
    const result = configSchema.safeParse({
      nodeEnv: process.env['NODE_ENV'],
      port: process.env['PORT'],
      host: process.env['HOST'],
      databaseUrl: process.env['DATABASE_URL'],
      directDatabaseUrl: process.env['DIRECT_DATABASE_URL'],
      databasePoolMax: process.env['DATABASE_POOL_MAX'],
      databaseStatementTimeoutMs: process.env['DATABASE_STATEMENT_TIMEOUT_MS'],
      mcpAllowedOrigins: process.env['MCP_ALLOWED_ORIGINS'],
      mcpAllowedHosts: process.env['MCP_ALLOWED_HOSTS'],
      mcpResourceUrl: process.env['MCP_RESOURCE_URL'],
      mcpMaxRequestBodyBytes: process.env['MCP_MAX_REQUEST_BODY_BYTES'],
      mcpRequestStateKey: process.env['MCP_REQUEST_STATE_KEY'],
      authIssuer: process.env['AUTH_ISSUER'],
      authJwksUrl: process.env['AUTH_JWKS_URL'],
      authRequiredScopes: process.env['AUTH_REQUIRED_SCOPES'],
      authRequireAtJwtTyp: process.env['AUTH_REQUIRE_AT_JWT_TYP'],
      authTypExceptionReason: process.env['AUTH_TYP_EXCEPTION_REASON'],
      authTypExceptionIssuer: process.env['AUTH_TYP_EXCEPTION_ISSUER'],
      authTenantClaim: process.env['AUTH_TENANT_CLAIM'],
      upstreamBaseUrl: process.env['UPSTREAM_BASE_URL'],
      upstreamApiKey: process.env['UPSTREAM_API_KEY'],
      upstreamTimeoutMs: process.env['UPSTREAM_TIMEOUT_MS'],
    });

    if (!result.success) {
      throw new Error(
        `Invalid configuration. Check environment variables.\n${JSON.stringify(
          result.error.format(),
          null,
          2
        )}`
      );
    }

    this._config = result.data;
  }

  get config(): Config {
    return this._config;
  }
}
