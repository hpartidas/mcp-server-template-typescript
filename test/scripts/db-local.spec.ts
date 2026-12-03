/**
 * `npm run db:setup` / `npm run dev` share this module for the schema
 * name, roles, and connection URLs (README "Local development"). The
 * command-running parts (`psql`, `start_compose_db`, `migrate`) call
 * `docker`/`psql` directly and are exercised by a real `npm run db:setup`
 * run, not a unit test; this covers the pure parts: how the schema name
 * and role passwords are derived, and how a role URL and the admin URL
 * are built.
 */
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run_file = promisify(execFile);
const DB_LOCAL_MODULE = join(__dirname, '..', '..', 'scripts', 'db-local.mjs');

interface Inspection {
  serviceSchema: string;
  ownerRole: string;
  appRole: string;
  passwords: { owner: string; app: string };
  roleUrl: string;
  adminUrl: string;
  usesCompose: boolean;
}

/** Imports db-local.mjs in a fresh Node ESM process with the given extra
 * environment variables, and reports back its derived settings. */
async function inspect(env: Record<string, string>): Promise<Inspection> {
  const { stdout } = await run_file(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
        import {
          admin_url, APP_ROLE, OWNER_ROLE, passwords, role_url, SERVICE_SCHEMA, uses_compose,
        } from ${JSON.stringify(DB_LOCAL_MODULE)};
        process.stdout.write(JSON.stringify({
          serviceSchema: SERVICE_SCHEMA,
          ownerRole: OWNER_ROLE,
          appRole: APP_ROLE,
          passwords: passwords(),
          roleUrl: role_url(APP_ROLE, passwords().app),
          adminUrl: admin_url(),
          usesCompose: uses_compose(),
        }));
      `,
    ],
    { env: { PATH: process.env['PATH'] ?? '', ...env } }
  );
  return JSON.parse(stdout) as Inspection;
}

describe('db-local shared settings', () => {
  it("defaults the schema to mcp_example, matching bootstrap.sql's placeholder", async () => {
    const result = await inspect({});

    expect(result.serviceSchema).toBe('mcp_example');
    expect(result.ownerRole).toBe('mcp_example_owner');
    expect(result.appRole).toBe('mcp_example_app');
  });

  it('SERVICE_SCHEMA overrides the schema and both role names', async () => {
    const result = await inspect({ SERVICE_SCHEMA: 'widgets_svc' });

    expect(result.serviceSchema).toBe('widgets_svc');
    expect(result.ownerRole).toBe('widgets_svc_owner');
    expect(result.appRole).toBe('widgets_svc_app');
  });

  it('defaults each role password to <role>_local, overridable from the shell', async () => {
    const defaulted = await inspect({});
    expect(defaulted.passwords).toEqual({
      owner: 'mcp_example_owner_local',
      app: 'mcp_example_app_local',
    });

    const overridden = await inspect({
      DB_OWNER_PASSWORD: 'secret-owner',
      DB_APP_PASSWORD: 'secret-app',
    });
    expect(overridden.passwords).toEqual({
      owner: 'secret-owner',
      app: 'secret-app',
    });
  });

  it("builds a role URL on the admin URL's host, scoped to the schema", async () => {
    const result = await inspect({});

    expect(result.roleUrl).toBe(
      'postgresql://mcp_example_app:mcp_example_app_local@localhost:54322/postgres?schema=mcp_example'
    );
  });

  it('LOCAL_DB_PORT changes the local admin URL port', async () => {
    const result = await inspect({ LOCAL_DB_PORT: '55555' });

    expect(result.adminUrl).toBe(
      'postgresql://postgres:postgres@localhost:55555/postgres'
    );
  });

  it('DATABASE_ADMIN_URL switches off compose mode and becomes the admin URL', async () => {
    const result = await inspect({
      DATABASE_ADMIN_URL:
        'postgresql://postgres:postgres@ci-host:5432/postgres',
    });

    expect(result.usesCompose).toBe(false);
    expect(result.adminUrl).toBe(
      'postgresql://postgres:postgres@ci-host:5432/postgres'
    );
  });
});
