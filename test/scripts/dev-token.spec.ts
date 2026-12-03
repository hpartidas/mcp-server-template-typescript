/**
 * `npm run dev:token` (README "Local development tokens"): the pure flag
 * parsing (`parse_token_flags`) and claim-building (`build_token_request`)
 * behind the script, pulled out so the --sub/--scope/--tenant/--no-tenant/
 * --ttl mapping is unit-testable without signing a real token or touching
 * `.dev-keys/`. Same spawned-child style as dev-env.spec.ts, for the same
 * reason (a genuine ES module Jest's CommonJS graph cannot `require()`).
 */
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run_file = promisify(execFile);
const DEV_TOKEN_MODULE = join(
  __dirname,
  '..',
  '..',
  'scripts',
  'dev-token.mjs'
);

interface TokenRequest {
  issuer: string;
  audience: string;
  subject: string;
  ttl: number;
  claims: Record<string, unknown>;
}

type Result = TokenRequest | { error: string };

/** Runs the real parse_token_flags + build_token_request in a fresh Node
 * ESM process and returns the result (or the Error message it threw). */
async function run(
  argv: string[],
  env: Record<string, string>
): Promise<Result> {
  const { stdout } = await run_file(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
        import { build_token_request, parse_token_flags } from ${JSON.stringify(DEV_TOKEN_MODULE)};
        const args = JSON.parse(process.env.DEV_TOKEN_TEST_ARGS);
        try {
          const flags = parse_token_flags(args.argv);
          const request = build_token_request(flags, args.env);
          process.stdout.write(JSON.stringify(request));
        } catch (error) {
          process.stdout.write(JSON.stringify({ error: error.message }));
        }
      `,
    ],
    {
      env: {
        PATH: process.env['PATH'] ?? '',
        DEV_TOKEN_TEST_ARGS: JSON.stringify({ argv, env }),
      },
    }
  );
  return JSON.parse(stdout) as Result;
}

describe('dev-token flag parsing and claim building', () => {
  it('defaults sub to dev-user, scope to every declared scope, and omits the tenant claim with no AUTH_TENANT_CLAIM configured', async () => {
    const result = (await run([], {})) as TokenRequest;

    expect(result.subject).toBe('dev-user');
    expect(result.claims['scope']).toBe(
      'widgets:read widgets:write upstream:read'
    );
    expect(Object.keys(result.claims)).toEqual(['scope']);
  });

  it('attaches the tenant claim under AUTH_TENANT_CLAIM when configured, with a default value', async () => {
    const result = (await run([], {
      AUTH_TENANT_CLAIM: 'org_id',
    })) as TokenRequest;

    expect(result.claims['org_id']).toBe('dev-tenant');
  });

  it('--tenant sets the tenant claim value', async () => {
    const result = (await run(['--tenant', 'acme'], {
      AUTH_TENANT_CLAIM: 'org_id',
    })) as TokenRequest;

    expect(result.claims['org_id']).toBe('acme');
  });

  it('--no-tenant omits the tenant claim even when AUTH_TENANT_CLAIM is configured', async () => {
    const result = (await run(['--no-tenant'], {
      AUTH_TENANT_CLAIM: 'org_id',
    })) as TokenRequest;

    expect(Object.keys(result.claims)).toEqual(['scope']);
  });

  it('--tenant without AUTH_TENANT_CLAIM configured fails clearly instead of silently dropping the value', async () => {
    const result = (await run(['--tenant', 'acme'], {})) as {
      error: string;
    };

    expect(result.error).toMatch(/AUTH_TENANT_CLAIM/);
  });

  it('--sub and --scope override the defaults', async () => {
    const result = (await run(
      ['--sub', 'alice', '--scope', 'widgets:read'],
      {}
    )) as TokenRequest;

    expect(result.subject).toBe('alice');
    expect(result.claims['scope']).toBe('widgets:read');
  });

  it('defaults the issuer and audience to the local dev values, overridable from the environment', async () => {
    const defaulted = (await run([], {})) as TokenRequest;
    expect(defaulted.issuer).toBe('https://dev-issuer.example.test');
    expect(defaulted.audience).toBe('http://localhost:3000/mcp');

    const overridden = (await run([], {
      AUTH_ISSUER: 'https://real-issuer.example.com',
      MCP_RESOURCE_URL: 'http://localhost:3010/mcp',
    })) as TokenRequest;
    expect(overridden.issuer).toBe('https://real-issuer.example.com');
    expect(overridden.audience).toBe('http://localhost:3010/mcp');
  });

  it('defaults --ttl to 3600 seconds', async () => {
    const result = (await run([], {})) as TokenRequest;

    expect(result.ttl).toBe(3600);
  });

  it('rejects a non-positive --ttl', async () => {
    const result = (await run(['--ttl', '0'], {})) as { error: string };

    expect(result.error).toMatch(/--ttl/);
  });

  it('rejects a non-integer --ttl', async () => {
    const result = (await run(['--ttl', 'soon'], {})) as { error: string };

    expect(result.error).toMatch(/--ttl/);
  });
});
