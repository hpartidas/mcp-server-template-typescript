import { Injectable } from '@nestjs/common';

import { BaseRepository } from '@/common/observability/base.repository';

import type { CreateWidgetInput, Widget } from './widgets.model';

/** Prefix of every logged `operation`: `<prefix>.<method name>`. The logged
 * `target` is always `db` (set by BaseRepository). */
const OPERATION_PREFIX = 'widgets';

/**
 * The repository owns ALL Prisma access for the feature (ADR-MCP-0003): services
 * never import PrismaService, and neither does this file: the client is
 * reachable only as the `db` argument of `this.logged_db_call`. It returns domain types (`Widget`), not Prisma
 * row types — the Date → ISO-string mapping AND the ownerKey drop happen
 * here, at the data boundary.
 *
 * Every read/write is scoped to `ownerKey` (the verified caller's owner key,
 * `<principal_kind>:<subject>`) — never trust a caller-supplied id alone to select the right
 * owner's row (MCP Rules § Auth: an argument narrows the query, it never
 * replaces the caller filter).
 *
 * Extends {@link BaseRepository} (ADR-MCP-0011 Amendment A1,
 * MCP-NFR-OBS-0003): BaseRepository holds the Prisma client in an ES
 * private field, so every method has to go through `this.logged_db_call`,
 * and each produces one `call.start`/`call.end` pair with `target: "db"`
 * and `operation: "widgets.<method name>"`, never SQL or parameters. No
 * constructor: NestJS injects BaseRepository's own constructor parameters.
 */
@Injectable()
export class WidgetsRepository extends BaseRepository {
  async create(input: CreateWidgetInput, owner_key: string): Promise<Widget> {
    return this.logged_db_call(`${OPERATION_PREFIX}.create`, async (db) => {
      const row = await db.widget.create({
        data: { name: input.name, ownerKey: owner_key },
      });
      return to_widget(row);
    });
  }

  /** Returns null when no row matches BOTH the id and the owner. */
  async find_by_id_for_owner(
    id: string,
    owner_key: string
  ): Promise<Widget | null> {
    return this.logged_db_call(
      `${OPERATION_PREFIX}.find_by_id_for_owner`,
      async (db) => {
        const row = await db.widget.findFirst({
          where: { id, ownerKey: owner_key },
        });
        return row === null ? null : to_widget(row);
      }
    );
  }

  /** Returns false when no row matched (idempotent-delete signal for the service). */
  async delete_by_id_for_owner(
    id: string,
    owner_key: string
  ): Promise<boolean> {
    return this.logged_db_call(
      `${OPERATION_PREFIX}.delete_by_id_for_owner`,
      async (db) => {
        const result = await db.widget.deleteMany({
          where: { id, ownerKey: owner_key },
        });
        return result.count > 0;
      }
    );
  }

  async count_for_owner(owner_key: string): Promise<number> {
    return this.logged_db_call(`${OPERATION_PREFIX}.count_for_owner`, (db) =>
      db.widget.count({ where: { ownerKey: owner_key } })
    );
  }
}

interface WidgetRow {
  id: string;
  name: string;
  ownerKey: string;
  createdAt: Date;
}

function to_widget(row: WidgetRow): Widget {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
  };
}
