import { Client } from 'pg';

/**
 * Verifies the least-privilege model `prisma/bootstrap.sql` sets up
 * (ADR-MCP-0012 MCP-NFR-SEC-0011): the app role has no DDL rights and no
 * access outside its own schema, and Supabase's public-facing roles have no
 * privileges on the schema at all. Runs against a REAL database bootstrapped
 * and migrated exactly as the CI `test-integration` job does (see
 * .github/workflows/ci.yml) — never mocked (MCP Rules § Tests).
 *
 * Needs DATABASE_URL (the app role) and DIRECT_DATABASE_URL (the owner
 * role — used here only to read privilege-check functions, which need no
 * special rights; this test never runs DDL as the owner, since the owner
 * itself has no cross-schema/database-level CREATE either, by the same
 * least-privilege design). Skips when either is absent, same convention as
 * widgets.repository.integration.spec.ts.
 *
 * The "app role cannot read a different schema" case additionally needs
 * DATABASE_ADMIN_URL, a true database-admin connection (the bootstrap
 * script's own `postgres`-equivalent role) — it is the only role with
 * database-level CREATE, needed to stand up a throwaway second schema
 * representing "another service". That one case is skipped (not the whole
 * suite) when it is absent; the CI integration job sets it from the same
 * credential that runs bootstrap.sql.
 */
const DATABASE_URL = process.env['DATABASE_URL'];
const DIRECT_DATABASE_URL = process.env['DIRECT_DATABASE_URL'];
const DATABASE_ADMIN_URL = process.env['DATABASE_ADMIN_URL'];

const describeIfDb =
  DATABASE_URL !== undefined && DIRECT_DATABASE_URL !== undefined
    ? describe
    : describe.skip;
const itIfAdminDb = DATABASE_ADMIN_URL !== undefined ? it : it.skip;

function schema_of(url: string): string {
  const schema = new URL(url).searchParams.get('schema');
  if (schema === null) {
    throw new Error('DATABASE_URL must carry ?schema=<service> for this test');
  }
  return schema;
}

describeIfDb('bootstrap.sql privilege model [MCP-NFR-SEC-0011]', () => {
  const schema = schema_of(DATABASE_URL as string);
  let appClient: Client;
  let ownerClient: Client;

  beforeAll(async () => {
    appClient = new Client({ connectionString: DATABASE_URL });
    await appClient.connect();
    // A superuser/admin connection to read pg_catalog and manage the
    // throwaway cross-schema fixture below — NOT the service's own owner
    // role (that would prove nothing about the app role's isolation).
    ownerClient = new Client({ connectionString: DIRECT_DATABASE_URL });
    await ownerClient.connect();
  });

  afterAll(async () => {
    await appClient.end();
    await ownerClient.end();
  });

  it('the Widget table exists, proving CI applied every migration from an empty database as the owner role [MCP-FR-0010]', async () => {
    const { rows } = await ownerClient.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
         WHERE table_schema = $1 AND table_name = 'Widget'
       ) AS exists`,
      [schema]
    );
    expect(rows[0]?.exists).toBe(true);
  });

  it('the app role cannot CREATE TABLE in its own schema (no DDL rights)', async () => {
    await appClient.query(`SET search_path TO ${JSON.stringify(schema)}`);
    await expect(
      appClient.query('CREATE TABLE probe_ddl_denied (id int)')
    ).rejects.toThrow(/permission denied/i);
  });

  it('the app role cannot DROP an existing table (no DDL rights)', async () => {
    await expect(
      appClient.query(`DROP TABLE ${schema}."Widget"`)
    ).rejects.toThrow(/must be owner|permission denied/i);
  });

  it('anon and authenticated have no USAGE on the schema (Data API cannot reach it)', async () => {
    const { rows } = await ownerClient.query<{
      anon_usage: boolean;
      authenticated_usage: boolean;
    }>(
      `SELECT
         has_schema_privilege('anon', $1, 'USAGE') AS anon_usage,
         has_schema_privilege('authenticated', $1, 'USAGE') AS authenticated_usage`,
      [schema]
    );
    expect(rows[0]?.anon_usage).toBe(false);
    expect(rows[0]?.authenticated_usage).toBe(false);
  });

  it('anon and authenticated have no SELECT on the schema tables', async () => {
    const { rows } = await ownerClient.query<{
      anon_select: boolean;
      authenticated_select: boolean;
    }>(
      `SELECT
         has_table_privilege('anon', $1, 'SELECT') AS anon_select,
         has_table_privilege('authenticated', $1, 'SELECT') AS authenticated_select`,
      [`${schema}."Widget"`]
    );
    expect(rows[0]?.anon_select).toBe(false);
    expect(rows[0]?.authenticated_select).toBe(false);
  });

  itIfAdminDb(
    'the app role cannot read a table in a different schema',
    async () => {
      const dbAdmin = new Client({ connectionString: DATABASE_ADMIN_URL });
      await dbAdmin.connect();
      try {
        // A throwaway fixture representing "another service's schema" —
        // created and torn down by a true database admin (the service's own
        // owner role has no database-level CREATE either, by the same
        // least-privilege design being tested here), never touched by the
        // app role except the one denied read below.
        await dbAdmin.query('CREATE SCHEMA IF NOT EXISTS other_service_probe');
        await dbAdmin.query(
          'CREATE TABLE IF NOT EXISTS other_service_probe.secret (id int)'
        );
        await dbAdmin.query(
          'REVOKE ALL ON SCHEMA other_service_probe FROM PUBLIC'
        );
        await expect(
          appClient.query('SELECT * FROM other_service_probe.secret')
        ).rejects.toThrow(/permission denied/i);
      } finally {
        await dbAdmin.query(
          'DROP SCHEMA IF EXISTS other_service_probe CASCADE'
        );
        await dbAdmin.end();
      }
    }
  );
});
