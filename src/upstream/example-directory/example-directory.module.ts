import { Module } from '@nestjs/common';

import { UpstreamHttpModule } from '@/upstream/upstream-http.module';

import { ExampleDirectoryClient } from './example-directory.client';

/**
 * One module per upstream client (MCP Rules § Upstream APIs). Exported so
 * McpModule can inject {@link ExampleDirectoryClient} into the `upstream.lookup`
 * tool the same way any other provider is injected.
 */
@Module({
  imports: [UpstreamHttpModule],
  providers: [ExampleDirectoryClient],
  exports: [ExampleDirectoryClient],
})
export class ExampleDirectoryModule {}
