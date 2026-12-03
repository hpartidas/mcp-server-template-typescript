/**
 * `npm run dev -- --real-auth` (README "Local development"):
 * `build_dev_real_auth_env` is the pure function behind the option, pulled
 * out so its override precedence (`.env.local` < shell, with `NODE_ENV`
 * and `DATABASE_URL` always forced) is unit-testable without spawning the
 * real `nest start --watch` child or touching the local database.
 *
 * `scripts/*.mjs` have no other unit tests apart from `dev-token`'s (see
 * dev-token.spec.ts); this follows the same style: run the real script as
 * a child process rather than reach into Jest's CommonJS module graph,
 * which cannot `require()` a genuine ES module (`dev-env.mjs` uses
 * `import`/`export`, same as every other script in this repo).
 */
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run_file = promisify(execFile);
const DEV_ENV_MODULE = join(__dirname, '..', '..', 'scripts', 'dev-env.mjs');

/** Runs the real `build_dev_real_auth_env` in a fresh Node ESM process and
 * returns its result, so the test exercises the actual exported function. */
async function build_dev_real_auth_env(
  process_env: Record<string, string>,
  local_env: Record<string, string>,
  database_url: string
): Promise<Record<string, string>> {
  const { stdout } = await run_file(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
        import { build_dev_real_auth_env } from ${JSON.stringify(DEV_ENV_MODULE)};
        const args = JSON.parse(process.env.DEV_ENV_TEST_ARGS);
        process.stdout.write(
          JSON.stringify(
            build_dev_real_auth_env(args.processEnv, args.localEnv, args.databaseUrl)
          )
        );
      `,
    ],
    {
      env: {
        PATH: process.env['PATH'] ?? '',
        DEV_ENV_TEST_ARGS: JSON.stringify({
          processEnv: process_env,
          localEnv: local_env,
          databaseUrl: database_url,
        }),
      },
    }
  );
  return JSON.parse(stdout) as Record<string, string>;
}

const LOCAL_DATABASE_URL =
  'postgresql://mcp_example_app:mcp_example_app_local@localhost:54322/postgres?schema=mcp_example';

describe('build_dev_real_auth_env', () => {
  it('keeps a real AUTH_ISSUER from .env.local untouched', async () => {
    const env = await build_dev_real_auth_env(
      {},
      { AUTH_ISSUER: 'https://real-issuer.example.com' },
      LOCAL_DATABASE_URL
    );

    expect(env['AUTH_ISSUER']).toBe('https://real-issuer.example.com');
  });

  it('always forces NODE_ENV to development and DATABASE_URL to the local app role', async () => {
    const env = await build_dev_real_auth_env(
      { NODE_ENV: 'production', DATABASE_URL: 'postgresql://someone-else/db' },
      {},
      LOCAL_DATABASE_URL
    );

    expect(env['NODE_ENV']).toBe('development');
    expect(env['DATABASE_URL']).toBe(LOCAL_DATABASE_URL);
  });

  it('lets .env.local supply a setting the shell does not override', async () => {
    const env = await build_dev_real_auth_env(
      {},
      { AUTH_ISSUER: 'https://staging-auth.example.com' },
      LOCAL_DATABASE_URL
    );

    expect(env['AUTH_ISSUER']).toBe('https://staging-auth.example.com');
  });

  it('lets the shell override both a default and .env.local', async () => {
    const env = await build_dev_real_auth_env(
      { MCP_RESOURCE_URL: 'http://localhost:3010/mcp' },
      { MCP_RESOURCE_URL: 'http://localhost:3005/mcp' },
      LOCAL_DATABASE_URL
    );

    expect(env['MCP_RESOURCE_URL']).toBe('http://localhost:3010/mcp');
  });

  it('carries through an unrelated variable from .env.local and the shell', async () => {
    const env = await build_dev_real_auth_env(
      { UPSTREAM_API_KEY: 'shell-key' },
      { UPSTREAM_BASE_URL: 'https://example.com/api' },
      LOCAL_DATABASE_URL
    );

    expect(env['UPSTREAM_API_KEY']).toBe('shell-key');
    expect(env['UPSTREAM_BASE_URL']).toBe('https://example.com/api');
  });
});
