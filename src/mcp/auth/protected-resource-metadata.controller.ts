import { Controller, Get } from '@nestjs/common';

import { ConfigService } from '@/config/config.service';

import {
  build_protected_resource_metadata,
  type ProtectedResourceMetadata,
} from './protected-resource-metadata';

/**
 * RFC 9728 Protected Resource Metadata — served at the generic well-known
 * location and the `/mcp` path variant `getOAuthProtectedResourceMetadataUrl`
 * points 401/403 challenges at (see bearer.pre-handler.ts). Unauthenticated
 * by design: an unauthenticated client follows 401 → resource_metadata →
 * authorization_servers to find the AS and obtain a token.
 */
@Controller('.well-known/oauth-protected-resource')
export class ProtectedResourceMetadataController {
  constructor(private readonly config: ConfigService) {}

  @Get()
  root(): ProtectedResourceMetadata {
    return build_protected_resource_metadata(this.config.config);
  }

  @Get('mcp')
  mcp(): ProtectedResourceMetadata {
    return build_protected_resource_metadata(this.config.config);
  }
}
