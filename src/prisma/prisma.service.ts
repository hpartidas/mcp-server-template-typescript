import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

import { ConfigService } from '@/config/config.service';

/**
 * Shared Prisma client. Prisma 7 connects through a driver adapter — here the
 * pg adapter, configured from DATABASE_URL. Connects on module init and
 * disconnects on shutdown (Nest shutdown hooks are enabled in main.ts).
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor(configService: ConfigService) {
    super({
      adapter: new PrismaPg(
        {
          connectionString: configService.config.databaseUrl,
          // Bounded pool per instance, sized from config (DATABASE_POOL_MAX,
          // required in production — ADR-MCP-0012 MCP-NFR-AVAIL-0002). Keep
          // (instances * max) <= DB max connections; a small default avoids
          // over-consuming a shared pooler ceiling. Front with PgBouncer/
          // Supavisor for many instances.
          max: configService.config.databasePoolMax,
          // A query over this bound is cancelled by Postgres itself rather
          // than holding a pooled connection forever (same ADR/NFR).
          statement_timeout: configService.config.databaseStatementTimeoutMs,
        },
        // The pg driver adapter does NOT interpret DATABASE_URL's `?schema=`
        // itself (that is a Prisma-engine convention, not a `pg`/libpq one)
        // — it must be passed explicitly as `options.schema`, or every
        // generated query silently targets `public` regardless of the URL
        // (ADR-MCP-0012: each server owns its own named schema).
        build_pg_options(configService.config.databaseUrl)
      ),
    });
  }

  /** `$connect` here and `$disconnect` below are known database calls
   * with no call.start/call.end lines (ADR-MCP-0011 MCP-NFR-OBS-0003 and
   * Known Residual Risks). A failed connect still fails startup. */
  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Prisma connected');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}

/** Extracts `?schema=<name>` from a Postgres connection string, undefined
 * when absent (falls back to the adapter's own default, `public`). */
export function schema_from_url(databaseUrl: string): string | undefined {
  try {
    return new URL(databaseUrl).searchParams.get('schema') ?? undefined;
  } catch {
    return undefined;
  }
}

/** Builds the {@link PrismaPg} options object, omitting `schema` entirely
 * (rather than setting it to `undefined`) when the URL carries none —
 * required under `exactOptionalPropertyTypes`. */
export function build_pg_options(databaseUrl: string): { schema?: string } {
  const schema = schema_from_url(databaseUrl);
  return schema !== undefined ? { schema } : {};
}
