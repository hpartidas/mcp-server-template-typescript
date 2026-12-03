/**
 * Parity gate for `dev-token.mjs`'s default `--scope`: it must always equal
 * `DECLARED_SCOPES` (src/mcp/tools/tool-scopes.ts) space-joined, in the
 * same order, or `dev:token`'s default silently falls behind the real
 * scope map the next time a tool, resource or prompt is added or removed
 * (CLAUDE.md's "shared derivation duplicated" / "duplicated source of
 * truth" red flags — this is the mechanical check those require instead of
 * a `// keep in sync` comment on its own).
 */
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { DECLARED_SCOPES } from '@/mcp/tools/tool-scopes';

const run_file = promisify(execFile);
const DEV_TOKEN_MODULE = join(
  __dirname,
  '..',
  '..',
  'scripts',
  'dev-token.mjs'
);

describe('dev-token default scope parity [tool-scopes.ts]', () => {
  it('matches DECLARED_SCOPES exactly, space-joined, in declaration order', async () => {
    // Non-vacuity: DECLARED_SCOPES must not be empty, or this test would
    // pass trivially against an empty string on both sides.
    expect(DECLARED_SCOPES.length).toBeGreaterThan(0);

    const { stdout } = await run_file(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
          import { DEFAULT_SCOPE } from ${JSON.stringify(DEV_TOKEN_MODULE)};
          process.stdout.write(DEFAULT_SCOPE);
        `,
      ],
      { env: { PATH: process.env['PATH'] ?? '' } }
    );

    expect(stdout).toBe(DECLARED_SCOPES.join(' '));
  });
});
