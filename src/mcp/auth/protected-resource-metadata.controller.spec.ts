import { type ConfigService } from '@/config/config.service';

import { ProtectedResourceMetadataController } from './protected-resource-metadata.controller';

describe('ProtectedResourceMetadataController', () => {
  const config = {
    config: {
      mcpResourceUrl: 'https://mcp.example.com/mcp',
      authIssuer: 'https://issuer.example.com',
      authJwksUrl: 'https://issuer.example.com/.well-known/jwks.json',
      authRequiredScopes: [],
    },
  } as unknown as ConfigService;

  it('serves the same document at the root and /mcp routes [MCP-FR-0005]', () => {
    const controller = new ProtectedResourceMetadataController(config);

    expect(controller.root()).toEqual(controller.mcp());
    expect(controller.root().resource).toBe('https://mcp.example.com/mcp');
  });
});
