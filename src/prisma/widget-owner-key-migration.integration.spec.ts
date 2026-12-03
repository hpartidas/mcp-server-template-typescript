import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

/**
 * ADR-MCP-0010 A1: the owner-key migration and its operator rollback script,
 * run against a real Postgres with rows that exist before the upgrade. CI
 * migrates an empty database, where the `legacy:` UPDATE touches nothing, so
 * this test stands up its own throwaway schema, applies the first migration,
 * seeds pre-upgrade rows, applies the rename migration, then runs the
 * rollback script and checks that every original value and name comes back.
 *
 * Needs DATABASE_ADMIN_URL (the bootstrap admin), the only role that can
 * create a schema; skipped without it, like the cross-schema case in
 * bootstrap-privileges.integration.spec.ts.
 */
const DATABASE_ADMIN_URL = process.env['DATABASE_ADMIN_URL'];
const describeIfAdminDb =
  DATABASE_ADMIN_URL !== undefined ? describe : describe.skip;

const ROOT = join(__dirname, '..', '..', 'prisma');
const FIRST_MIGRATION = join(
  ROOT,
  'migrations',
  '20260929190539_add_widget_owner_sub',
  'migration.sql'
);
const RENAME_MIGRATION_NAME = '20260930120000_rename_widget_owner_key';
const RENAME_MIGRATION = join(
  ROOT,
  'migrations',
  RENAME_MIGRATION_NAME,
  'migration.sql'
);
const ROLLBACK = join(ROOT, 'rollback', `${RENAME_MIGRATION_NAME}.down.sql`);

// A fixed, test-only schema name; dropped before and after the run.
const SCHEMA = 'owner_key_migration_it';

/** psql's `:"schema"` interpolation, done the same way psql does it for a
 * plain identifier: a double-quoted name. The script uses no other psql
 * variable. */
function with_schema_variable(sql: string, schema: string): string {
  expect(sql).toContain(':"schema"');
  return sql.replace(/:"schema"/g, `"${schema}"`);
}

describeIfAdminDb('owner-key migration and rollback [MCP-FR-0011]', () => {
  let admin: Client;

  async function owners(column: string): Promise<Record<string, string>> {
    const result = await admin.query<{ id: string; owner: string }>(
      `SELECT id, "${column}" AS owner FROM "${SCHEMA}"."Widget" ORDER BY id`
    );
    return Object.fromEntries(result.rows.map((row) => [row.id, row.owner]));
  }

  async function index_names(): Promise<string[]> {
    const result = await admin.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename = 'Widget' ORDER BY indexname`,
      [SCHEMA]
    );
    return result.rows.map((row) => row.indexname);
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: DATABASE_ADMIN_URL });
    await admin.connect();
    await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await admin.query(`CREATE SCHEMA "${SCHEMA}"`);
    // The rollback script deletes its migration's row here, as it would in
    // a Prisma-managed schema.
    await admin.query(
      `CREATE TABLE "${SCHEMA}"."_prisma_migrations" (migration_name TEXT NOT NULL)`
    );
  });

  afterAll(async () => {
    await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await admin.end();
  });

  it('moves pre-upgrade owners into legacy:, and the rollback script restores every value and name', async () => {
    await admin.query(`SET search_path TO "${SCHEMA}"`);
    await admin.query(readFileSync(FIRST_MIGRATION, 'utf8'));
    await admin.query(
      `INSERT INTO "Widget" (id, name, "ownerSub") VALUES
         ('w1', 'a', 'alice'), ('w2', 'b', 'user:bob'), ('w3', 'c', 'client:svc')`
    );

    await admin.query(readFileSync(RENAME_MIGRATION, 'utf8'));
    await admin.query(
      `INSERT INTO "_prisma_migrations" (migration_name) VALUES ($1)`,
      [RENAME_MIGRATION_NAME]
    );

    expect(await owners('ownerKey')).toEqual({
      w1: 'legacy:alice',
      w2: 'legacy:user:bob',
      w3: 'legacy:client:svc',
    });
    expect(await index_names()).toEqual(['Widget_ownerKey_idx', 'Widget_pkey']);

    // Rows the new code writes, one per kind.
    await admin.query(
      `INSERT INTO "Widget" (id, name, "ownerKey") VALUES
         ('w4', 'd', 'user:alice'), ('w5', 'e', 'client:svc')`
    );

    // Run the rollback from a connection whose search_path does NOT name the
    // schema, as an operator's psql session would: the script must select it
    // itself from the schema variable.
    await admin.query('RESET search_path');
    await admin.query(
      with_schema_variable(readFileSync(ROLLBACK, 'utf8'), SCHEMA)
    );

    expect(await owners('ownerSub')).toEqual({
      w1: 'alice',
      w2: 'user:bob',
      w3: 'client:svc',
      w4: 'alice',
      w5: 'svc',
    });
    expect(await index_names()).toEqual(['Widget_ownerSub_idx', 'Widget_pkey']);
    const remaining = await admin.query(
      `SELECT migration_name FROM "${SCHEMA}"."_prisma_migrations"`
    );
    expect(remaining.rows).toEqual([]);
  });
});
