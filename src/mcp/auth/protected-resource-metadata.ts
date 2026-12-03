import type { Config } from '@/config/config.schema';

import { DECLARED_SCOPES } from '../tools/tool-scopes';

/**
 * RFC 9728 Protected Resource Metadata document. Hand-built to the schema's
 * required shape (`resource` only) rather than through the SDK's
 * `buildOAuthProtectedResourceMetadata`/`oauthMetadataResponse`, which both
 * require a full RFC 8414 Authorization Server metadata object
 * (`authorization_endpoint`, `token_endpoint`, ...) — this template's config
 * only knows the issuer and its JWKS URL, not the AS's full metadata, so
 * mirroring `/.well-known/oauth-authorization-server` here would mean
 * fabricating endpoints. A conservative, documented choice (ADR-MCP-0001 is
 * silent on this; the auth ADR, planned, owns the full AS-discovery story).
 */
export interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  jwks_uri: string;
  bearer_methods_supported: string[];
  scopes_supported?: string[];
}

/**
 * ADR-MCP-0009 MCP-FR-0005: scopes_supported MUST cover every declared tool
 * scope. Always present (union of the endpoint-wide AUTH_REQUIRED_SCOPES
 * config and DECLARED_SCOPES), deduplicated, in a stable order.
 */
function scopes_supported(config: Config): string[] {
  return [...new Set([...config.authRequiredScopes, ...DECLARED_SCOPES])];
}

export function build_protected_resource_metadata(
  config: Config
): ProtectedResourceMetadata {
  return {
    resource: config.mcpResourceUrl,
    authorization_servers: [config.authIssuer],
    jwks_uri: config.authJwksUrl,
    bearer_methods_supported: ['header'],
    scopes_supported: scopes_supported(config),
  };
}
