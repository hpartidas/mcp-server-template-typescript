import path from 'node:path';

import {
  SHARED_HTTP_FILE,
  scan_http_call_sites,
  type HttpCallViolation,
} from './support/http-call-sites';
import { GATE_FIXTURES } from './support/lint-gate-fixtures';

/**
 * ADR-MCP-0011 Amendment A1, MCP-NFR-OBS-0003: every HTTP call leaves
 * through the one shared class, and that class logs it.
 *
 * The check parses source with the TypeScript compiler
 * (support/http-call-sites.ts) and fails when:
 * - `fetch` is referenced anywhere in production source except inside
 *   the ES private method `UpstreamHttpClient.#fetch` in
 *   src/upstream/upstream-http.client.ts;
 * - `#fetch` is referenced anywhere except as the callee of a direct call
 *   inside a function passed to `with_call_logging` (`.call`, `.bind` and a
 *   bare read all fail). No other class can name `#fetch` at all: `tsc`
 *   rejects it, and lint-gates.spec.ts proves that with a subclass fixture.
 *
 * It replaces an earlier check that only asked whether an upstream file
 * imported the call logger, which passed a client that imported it and
 * then called fetch outside it. The lint rules in eslint.config.mjs cover
 * the other routes (the global object, Node HTTP modules, HTTP libraries);
 * lint-gates.spec.ts proves those.
 */

const REPO_ROOT = path.resolve(__dirname, '../..');
const SRC_ROOT = path.join(REPO_ROOT, 'src');
const FIXTURE_SRC_ROOT = path.join(REPO_ROOT, 'test/fixtures/lint-gates/src');

function key(v: Pick<HttpCallViolation, 'file' | 'kind'>): string {
  return `${v.file} ${v.kind}`;
}

describe('HTTP calls go through the shared UpstreamHttpClient and its call logger [MCP-NFR-OBS-0003]', () => {
  it('src/ has exactly one fetch reference, in UpstreamHttpClient.#fetch, and every #fetch reference is a call inside with_call_logging', () => {
    const scan = scan_http_call_sites(SRC_ROOT);

    // Non-vacuity: the scan read real files and found the one allowed
    // fetch and at least one allowed #fetch call. A broken path or
    // parser that sees nothing cannot pass.
    expect(scan.filesScanned).toBeGreaterThan(10);
    expect(scan.fetchReferences).toBe(1);
    expect(scan.privateFetchReferences).toBeGreaterThanOrEqual(1);

    expect(scan.violations).toEqual([]);
  });

  it('the allowed fetch really is in the shared HTTP file (positive control)', () => {
    const scan = scan_http_call_sites(SRC_ROOT);
    expect(SHARED_HTTP_FILE).toBe('upstream/upstream-http.client.ts');
    expect(scan.fetchReferences).toBe(1);
  });

  it('reports exactly the fixtures that call fetch outside the shared class, or use #fetch outside the call logger', () => {
    const scan = scan_http_call_sites(FIXTURE_SRC_ROOT);

    const expected = GATE_FIXTURES.flatMap((f) =>
      (f.arch ?? []).map((kind) =>
        key({ file: f.file.replace(/^src\//, ''), kind })
      )
    ).sort();
    // Non-vacuity: both kinds are exercised.
    expect(
      expected.some((k) => k.endsWith('fetch_outside_shared_client'))
    ).toBe(true);
    expect(
      expected.some((k) => k.endsWith('private_fetch_outside_call_logger'))
    ).toBe(true);

    expect(scan.violations.map(key).sort()).toEqual(expected);
  });
});
