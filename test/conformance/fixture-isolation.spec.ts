import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  PROMPT_SCOPES,
  RESOURCE_SCOPES,
  TOOL_SCOPES,
  type ResourceEntry,
} from '@/mcp/tools/tool-scopes';

import {
  CONFORMANCE_PROMPT_SCOPES,
  CONFORMANCE_RESOURCE_SCOPES,
  CONFORMANCE_TOOL_SCOPES,
} from './conformance-fixture-scopes';

/**
 * Proves the production build never registers the conformance suite's
 * fixtures, from two independent directions:
 *
 * 1. The single shared source of truth for what the real dispatch guard
 *    (dispatch-scope.ts) and the real registrar (scope-registration.ts)
 *    will answer — `@/mcp/tools/tool-scopes` — is imported here UNPATCHED
 *    (this spec never touches fixture-server.ts's require-cache patch,
 *    which only exists inside that script's own process). If a conformance
 *    name ever leaked into the real file, every tool/resource/prompt call
 *    for it would stop being `unlisted` in production — this test would
 *    catch that before any server does.
 * 2. `tsconfig.build.json` (the config `nest build`/`dist/main.js` actually
 *    compiles) excludes `test/` outright, so even if fixture-server.ts
 *    somehow were imported from src/ (it never is — grepped below), the
 *    production build would not carry it in the first place.
 */
describe('conformance fixtures are isolated from the production build', () => {
  it('declares no conformance tool name in the production TOOL_SCOPES [AC-isolation]', () => {
    for (const name of Object.keys(CONFORMANCE_TOOL_SCOPES)) {
      expect(Object.hasOwn(TOOL_SCOPES, name)).toBe(false);
    }
  });

  it('declares no conformance resource name in the production RESOURCE_SCOPES [AC-isolation]', () => {
    for (const name of Object.keys(CONFORMANCE_RESOURCE_SCOPES)) {
      expect(Object.hasOwn(RESOURCE_SCOPES, name)).toBe(false);
    }
    // Also check by URI/URI template, the SDK's own dispatch key — a name
    // mismatch with a matching URI would still leak the fixture.
    const entry_uri = (entry: ResourceEntry): string =>
      'uri' in entry ? entry.uri : entry.uri_template;
    const entries = (map: Record<string, ResourceEntry>): ResourceEntry[] =>
      Object.values(map);
    const productionUris = entries(RESOURCE_SCOPES).map(entry_uri);
    const fixtureUris = entries(CONFORMANCE_RESOURCE_SCOPES).map(entry_uri);
    for (const uri of fixtureUris) {
      expect(productionUris).not.toContain(uri);
    }
  });

  it('declares no conformance prompt name in the production PROMPT_SCOPES [AC-isolation]', () => {
    for (const name of Object.keys(CONFORMANCE_PROMPT_SCOPES)) {
      expect(Object.hasOwn(PROMPT_SCOPES, name)).toBe(false);
    }
  });

  it("tsconfig.build.json (nest build's own project file) excludes test/ entirely [AC-isolation]", () => {
    const raw = readFileSync(
      join(__dirname, '..', '..', 'tsconfig.build.json'),
      'utf8'
    );
    const parsed = JSON.parse(raw) as { exclude?: string[] };
    expect(parsed.exclude).toContain('test');
  });

  it('nothing under src/ references test/conformance [AC-isolation]', () => {
    // A grep, not an import graph walk: this spec runs from test/, and a
    // reference from src/ into test/ would be caught here before it could
    // ever be caught by (the much later) "does dist/ contain it" check —
    // and unlike that check, this one does not depend on a prior build.
    const repoRoot = join(__dirname, '..', '..');
    let output = '';
    try {
      output = execFileSync(
        'grep',
        ['-rl', 'test/conformance', '--include=*.ts', 'src'],
        { cwd: repoRoot, encoding: 'utf8' }
      );
    } catch (err) {
      // grep exits 1 when it finds nothing — that is the PASSING case here.
      const asNodeError = err as { status?: number };
      if (asNodeError.status !== 1) throw err;
    }
    expect(output.trim()).toBe('');
  });
});
