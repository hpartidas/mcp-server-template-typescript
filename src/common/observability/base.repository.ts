import { Injectable } from '@nestjs/common';
// Real (non type-only) imports: NestJS DI needs the actual class references
// in emitted metadata to resolve these constructor parameters (see
// mcp-server.factory.ts's comment for the full explanation).
import { PinoLogger } from 'nestjs-pino';

import { PrismaService } from '@/prisma/prisma.service';

import { with_db_call_logging } from './call-logger';

/** The database client a repository query receives inside
 * {@link BaseRepository.logged_db_call}. */
export type DbClient = PrismaService;

/**
 * ADR-MCP-0011 Amendment A1, MCP-NFR-OBS-0003: every database call from a
 * repository is wrapped in one call.start/call.end pair.
 *
 * The Prisma client lives in an ES private field (`#prisma`), not a
 * TypeScript `private` one. A TS `private` field is still an ordinary
 * property at runtime and `this['prisma']` or a cast reaches it; an ES
 * private name is unreachable from any code outside this class body,
 * including a subclass. So the only way to reach the client this class
 * holds is {@link logged_db_call}, which hands it to the callback only inside
 * the call logger. The lint gates block the listed other routes to a
 * database client (CALL_LOGGING_BANS in eslint.config.mjs). A subclass that writes `this.prisma` or `this.#prisma`
 * fails `tsc` (test/ci/lint-gates.spec.ts proves both).
 *
 * Subclasses normally declare NO constructor: NestJS reads the inherited
 * `design:paramtypes` of this class, so `@Injectable() class X extends
 * BaseRepository {}` gets PrismaService and PinoLogger injected here. A repository that needs another dependency uses property
 * injection (`@Inject(Other) private readonly other!: Other`), because
 * importing PrismaService into a `*.repository.ts` file is banned by
 * eslint.config.mjs.
 *
 * `operation` is the repository method's own name (`widgets.find_by_id_for_owner`),
 * never SQL or parameters (MCP Rules § Database). `target` is fixed to
 * `"db"` by {@link with_db_call_logging}.
 */
@Injectable()
export abstract class BaseRepository {
  readonly #prisma: DbClient;
  readonly #pinoLogger: PinoLogger;

  constructor(prisma: PrismaService, pinoLogger: PinoLogger) {
    this.#prisma = prisma;
    this.#pinoLogger = pinoLogger;
  }

  protected async logged_db_call<T>(
    operation: string,
    fn: (client: DbClient) => Promise<T>
  ): Promise<T> {
    return with_db_call_logging(
      { pinoLogger: this.#pinoLogger },
      operation,
      () => fn(this.#prisma)
    );
  }
}
