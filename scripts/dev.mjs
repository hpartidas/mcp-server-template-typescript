#!/usr/bin/env node
/**
 * `npm run dev` (README "Local development"): the whole server locally
 * with one command.
 *
 * 1. Starts the local Supabase Postgres (docker compose `db`), then runs
 *    the idempotent `db:setup` (bootstrap, role passwords, migrations) on
 *    every start — a setup that stopped half way is completed, never
 *    skipped.
 * 2. Starts the local JWKS server for `npm run dev:token` tokens, unless
 *    `--real-auth` is passed.
 * 3. Starts the server in watch mode as the app role, with `.env.local`
 *    loaded for everything else.
 *
 * By default, the development issuer and the local JWKS URL always win
 * over `.env.local`, so a copy of `.env.example` (which lists a real
 * authorization server) still accepts `dev:token` tokens.
 *
 * `--real-auth` keeps `.env.local`'s real `AUTH_ISSUER` / `AUTH_JWKS_URL` /
 * `MCP_RESOURCE_URL` / `AUTH_TENANT_CLAIM` instead (`build_dev_real_auth_env`,
 * dev-env.mjs) and does not start the local JWKS server, since the tokens
 * it would serve are signed by an issuer the server is no longer
 * configured to trust. A server built from this template that wants a
 * one-word command for that adds its own `dev:<provider>` script (for
 * example `dev:auth0`, named after its authorization provider, never a
 * provider-named script in the template itself) that runs
 * `node scripts/dev.mjs --real-auth` (README "Local development").
 */
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';

import {
  APP_ROLE,
  passwords,
  role_url,
  start_compose_db,
} from './db-local.mjs';
import { build_dev_real_auth_env, read_env_local } from './dev-env.mjs';

const DEV_JWKS_PORT = process.env['DEV_JWKS_PORT'] ?? '3999';

const { values } = parseArgs({
  options: { 'real-auth': { type: 'boolean', default: false } },
  strict: true,
});

start_compose_db();
// db:setup is idempotent (bootstrap, role passwords, migrations), so it runs
// on every start: a setup that stopped half way is completed, never skipped.
await import('./db-setup.mjs');

const database_url = role_url(APP_ROLE, passwords().app);
const local = read_env_local();

const env = values['real-auth']
  ? build_dev_real_auth_env(process.env, local, database_url)
  : {
      NODE_ENV: 'development',
      ...local,
      ...process.env,
      // Always the local database role and the local token issuer.
      DATABASE_URL: database_url,
      AUTH_ISSUER: 'https://dev-issuer.example.test',
      AUTH_JWKS_URL: `http://127.0.0.1:${DEV_JWKS_PORT}/.well-known/jwks.json`,
      MCP_RESOURCE_URL: 'http://localhost:3000/mcp',
    };
env['DEV_JWKS_PORT'] = DEV_JWKS_PORT;
// The server never needs the owner role or the admin URL.
delete env['DIRECT_DATABASE_URL'];
delete env['DATABASE_ADMIN_URL'];

const children = values['real-auth']
  ? []
  : [
      spawn(process.execPath, ['scripts/dev-jwks-server.mjs'], {
        env,
        stdio: 'inherit',
      }),
    ];
children.push(
  spawn('npx', ['nest', 'start', '--watch'], { env, stdio: 'inherit' })
);

function stop(code) {
  for (const child of children) child.kill('SIGTERM');
  process.exit(code);
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));
for (const child of children) child.on('exit', (code) => stop(code ?? 0));
