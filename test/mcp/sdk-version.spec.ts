import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * MCP-FR-0002: "A test asserts the installed SDK major version is 2 and
 * fails on any other major, so an upgrade cannot land without changing this
 * ADR." Fails loudly on a major bump — see ADR-MCP-0001's Decision ("a spec
 * revision change or an SDK major version requires a new or amended ADR").
 *
 * Reads the installed package's own package.json from disk rather than
 * `require('@modelcontextprotocol/server/package.json')` — the package's
 * `exports` map does not expose that subpath, so the require form throws
 * ERR_PACKAGE_PATH_NOT_EXPORTED.
 */
describe('installed MCP SDK major version [MCP-FR-0002]', () => {
  it('pins @modelcontextprotocol/server to major version 2', () => {
    const entry = require.resolve('@modelcontextprotocol/server');
    // entry resolves into .../node_modules/@modelcontextprotocol/server/dist/index.cjs
    const packageRoot = dirname(dirname(entry));
    const pkg = JSON.parse(
      readFileSync(join(packageRoot, 'package.json'), 'utf8')
    ) as { version: string };

    const major = Number(pkg.version.split('.')[0]);
    expect(major).toBe(2);
  });
});
