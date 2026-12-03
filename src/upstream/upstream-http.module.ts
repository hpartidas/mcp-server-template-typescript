import { Module } from '@nestjs/common';

import { UpstreamHttpClient } from './upstream-http.client';

/**
 * Provides the one shared {@link UpstreamHttpClient}. Every upstream client
 * module imports this and sends its requests through it, never through
 * `fetch` (ADR-MCP-0011 Amendment A1, MCP-NFR-OBS-0003).
 */
@Module({
  providers: [UpstreamHttpClient],
  exports: [UpstreamHttpClient],
})
export class UpstreamHttpModule {}
