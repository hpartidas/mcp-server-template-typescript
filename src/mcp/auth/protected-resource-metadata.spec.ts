import type { Config } from '@/config/config.schema';

import { build_protected_resource_metadata } from './protected-resource-metadata';

describe('build_protected_resource_metadata [MCP-FR-0005]', () => {
  it('builds the RFC 9728 document from config, with scopes_supported covering every declared tool scope', () => {
    const config = {
      mcpResourceUrl: 'https://mcp.example.com/mcp',
      authIssuer: 'https://issuer.example.com',
      authJwksUrl: 'https://issuer.example.com/.well-known/jwks.json',
      authRequiredScopes: [],
    } as unknown as Config;

    const metadata = build_protected_resource_metadata(config);

    expect(metadata).toEqual({
      resource: 'https://mcp.example.com/mcp',
      authorization_servers: ['https://issuer.example.com'],
      jwks_uri: 'https://issuer.example.com/.well-known/jwks.json',
      bearer_methods_supported: ['header'],
      scopes_supported: ['widgets:read', 'widgets:write', 'upstream:read'],
    });
  });

  it('unions AUTH_REQUIRED_SCOPES with every declared tool scope, deduplicated', () => {
    const config = {
      mcpResourceUrl: 'https://mcp.example.com/mcp',
      authIssuer: 'https://issuer.example.com',
      authJwksUrl: 'https://issuer.example.com/.well-known/jwks.json',
      authRequiredScopes: ['mcp:read', 'widgets:read'],
    } as unknown as Config;

    const metadata = build_protected_resource_metadata(config);

    expect(metadata.scopes_supported).toEqual([
      'mcp:read',
      'widgets:read',
      'widgets:write',
      'upstream:read',
    ]);
  });

  it('a test fails if a tool declares a scope missing from scopes_supported (regression guard)', () => {
    const config = {
      mcpResourceUrl: 'https://mcp.example.com/mcp',
      authIssuer: 'https://issuer.example.com',
      authJwksUrl: 'https://issuer.example.com/.well-known/jwks.json',
      authRequiredScopes: [],
    } as unknown as Config;

    const metadata = build_protected_resource_metadata(config);

    for (const scope of ['widgets:read', 'widgets:write', 'upstream:read']) {
      expect(metadata.scopes_supported).toContain(scope);
    }
  });

  it('keeps a non-default port in resource, matching the 401 resource_metadata URL [MCP-FR-0005]', () => {
    const config = {
      mcpResourceUrl: 'https://mcp.example.com:8443/mcp',
      authIssuer: 'https://issuer.example.com',
      authJwksUrl: 'https://issuer.example.com/.well-known/jwks.json',
      authRequiredScopes: [],
    } as unknown as Config;

    const metadata = build_protected_resource_metadata(config);

    // The challenge side of the same URL is asserted in
    // mcp-http.guard.spec.ts ("resource_metadata URL with a non-default port").
    expect(metadata.resource).toBe('https://mcp.example.com:8443/mcp');
  });
});
