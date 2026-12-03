/**
 * Shared `.env.local` reading for the `dev` family of scripts (`dev.mjs`).
 * Pulled out so every mode reads it the same way instead of each copying
 * the parse: it is a local file that may hold a real authorization-server
 * credential (README "Local development"), so it is read once, parsed
 * into the child's env, and never printed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

/** `.env.local`'s contents as a plain object, or `{}` when the file is absent. */
export function read_env_local() {
  return existsSync('.env.local')
    ? parseEnv(readFileSync('.env.local', 'utf8'))
    : {};
}

/**
 * `npm run dev -- --real-auth`'s runtime environment (README "Local
 * development"): keeps the real `AUTH_ISSUER` / `AUTH_JWKS_URL` /
 * `MCP_RESOURCE_URL` / `AUTH_TENANT_CLAIM` from `.env.local` or the shell
 * instead of forcing the local development issuer `dev.mjs` uses by
 * default, so a real MCP client's sign-in flow has a real authorization
 * server to find. Precedence is `.env.local` < shell — the opposite of
 * `dev.mjs`'s default auth settings, which it forces last so
 * `dev:token` tokens keep working — here nothing about auth is forced, it
 * is entirely `.env.local`/the shell's call. `NODE_ENV` and `DATABASE_URL`
 * still always win: this still runs the local Postgres stack as the app
 * role, only the authorization settings are left alone.
 *
 * A server built from this template that wants a one-word command for
 * this adds its own `dev:<provider>` script, named after its
 * authorization provider (for example `dev:auth0`, never after the
 * technology), that runs `node scripts/dev.mjs --real-auth` — optionally
 * with its own provider defaults layered into `.env.local` first. The
 * template itself ships no such script: it has no fixed provider to name
 * one after (README "Local development").
 */
export function build_dev_real_auth_env(process_env, local_env, database_url) {
  return {
    ...local_env,
    ...process_env,
    NODE_ENV: 'development',
    DATABASE_URL: database_url,
  };
}
