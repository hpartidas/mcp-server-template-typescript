import { Global, Module } from '@nestjs/common';

import { PrismaHealthCheck } from './prisma-health.check';
import { PrismaService } from './prisma.service';

/**
 * Global Prisma module. `PrismaService` is injectable in any feature module
 * without re-importing; only BaseRepository takes it (ADR-MCP-0003,
 * ADR-MCP-0011 Amendment A1). `PrismaHealthCheck` is the readiness probe's
 * database ping, so the health controller never touches the client.
 */
@Global()
@Module({
  providers: [PrismaService, PrismaHealthCheck],
  exports: [PrismaService, PrismaHealthCheck],
})
export class PrismaModule {}
