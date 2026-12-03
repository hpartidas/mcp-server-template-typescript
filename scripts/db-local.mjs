/**
 * Shared settings for `npm run db:setup` and `npm run dev` (README "Local
 * development"): this server's schema and its two roles, and how to reach
 * the database.
 *
 * Two modes, one procedure:
 * - Local: the `db` service of docker-compose.yml, reached with
 *   `docker compose exec db psql` (no psql needed on the host).
 * - `DATABASE_ADMIN_URL` set (CI, or any other Postgres): host `psql`
 *   against that URL.
 *
 * The schema name comes from one config value, `SERVICE_SCHEMA` (default
 * `mcp_example`, matching `prisma/bootstrap.sql`'s placeholder) — a real
 * server renames both together. The local role passwords are fixed,
 * local-only values; hosted environments set their own out of band
 * (ADR-MCP-0012).
 */
import { execFileSync } from 'node:child_process';

export const SERVICE_SCHEMA = process.env['SERVICE_SCHEMA'] ?? 'mcp_example';
export const OWNER_ROLE = `${SERVICE_SCHEMA}_owner`;
export const APP_ROLE = `${SERVICE_SCHEMA}_app`;
// The image's `postgres` database: on Supabase's image the `postgres` role
// owns it, and may not create schemas in a compose-provisioned app
// database. Port matches docker-compose.yml's `db` service mapping
// (Supabase's local CLI default, so it does not collide with a system-wide
// Postgres on 5432).
const LOCAL_ADMIN_URL = `postgresql://postgres:postgres@localhost:${process.env['LOCAL_DB_PORT'] ?? '54322'}/postgres`;

export function admin_url() {
  return process.env['DATABASE_ADMIN_URL'] ?? LOCAL_ADMIN_URL;
}

export function uses_compose() {
  return process.env['DATABASE_ADMIN_URL'] === undefined;
}

export function passwords() {
  return {
    owner: process.env['DB_OWNER_PASSWORD'] ?? `${OWNER_ROLE}_local`,
    app: process.env['DB_APP_PASSWORD'] ?? `${APP_ROLE}_local`,
  };
}

/** The connection URL for one of the two roles, on the admin URL's host. */
export function role_url(role, password) {
  const url = new URL(admin_url());
  url.username = role;
  url.password = password;
  url.search = `?schema=${SERVICE_SCHEMA}`;
  return url.href;
}

/** Runs psql with `args`, as the admin, feeding `input` on stdin. */
export function psql(args, input) {
  const common = ['-v', 'ON_ERROR_STOP=1', '-q', ...args];
  if (uses_compose()) {
    return execFileSync(
      'docker',
      [
        'compose',
        'exec',
        '-T',
        'db',
        'psql',
        '-U',
        'postgres',
        '-d',
        'postgres',
        ...common,
      ],
      { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] }
    );
  }
  return execFileSync('psql', [admin_url(), ...common], {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'inherit'],
  });
}

export function start_compose_db() {
  if (!uses_compose()) return;
  execFileSync('docker', ['compose', 'up', '-d', '--wait', 'db'], {
    stdio: 'inherit',
  });
}

/** True once the bootstrap has created the app role. */
export function is_bootstrapped() {
  const out = psql([
    '-tA',
    '-c',
    `SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}'`,
  ]);
  return out.trim() === '1';
}

/** `prisma migrate deploy` as the owner role. */
export function migrate() {
  const { owner } = passwords();
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    stdio: 'inherit',
    env: { ...process.env, DIRECT_DATABASE_URL: role_url(OWNER_ROLE, owner) },
  });
}
