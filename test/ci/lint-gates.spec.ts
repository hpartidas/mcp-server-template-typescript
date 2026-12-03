import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';

import { list_source_files } from './support/http-call-sites';
import { GATE_FIXTURES, type GateFixture } from './support/lint-gate-fixtures';

/**
 * ADR-MCP-0011 Amendment A1, MCP-NFR-OBS-0003: proves each call-logging gate
 * in eslint.config.mjs fires on the bypass it exists to block, and stays
 * quiet on compliant code.
 *
 * The fixtures live in test/fixtures/lint-gates/src, a mirror of src/ that
 * the normal lint, tsc and coverage runs never see. They are linted by the
 * ESLint class with the repo's own eslint.config.mjs and the fixture root
 * as cwd, so the config's `src/**` blocks apply to them exactly as they
 * apply to real source (test/ci/support/run-lint-gates.mjs explains why it
 * runs in a child process). The two bypasses no lint rule can see (a
 * subclass naming `this.prisma` or `this.#prisma`) are proved against the
 * TypeScript compiler instead.
 */

const REPO_ROOT = path.resolve(__dirname, '../..');
const FIXTURE_ROOT = path.join(REPO_ROOT, 'test/fixtures/lint-gates');
const RUNNER = path.join(__dirname, 'support/run-lint-gates.mjs');

interface LintMessage {
  ruleId: string | null;
  severity: number;
  message: string;
}
interface LintResult {
  file: string;
  messages: LintMessage[];
}

function run_eslint_on_fixtures(): Map<string, LintMessage[]> {
  const stdout = execFileSync(
    process.execPath,
    [RUNNER, REPO_ROOT, FIXTURE_ROOT],
    { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  );
  const results = JSON.parse(stdout) as LintResult[];
  return new Map(results.map((r) => [r.file, r.messages]));
}

interface CallLoggingBans {
  db_modules: string[];
  db_module_prefixes: string[];
  network_modules: string[];
  network_module_prefixes: string[];
  globals: string[];
  properties: string[];
  named_imports: string[];
  syntax: string[];
  rules: string[];
}

/** eslint.config.mjs's CALL_LOGGING_BANS export, read through the same
 * child process, so the list the test checks is the list ESLint enforces. */
function read_bans(): CallLoggingBans {
  const stdout = execFileSync(process.execPath, [RUNNER, '--bans', REPO_ROOT], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  return JSON.parse(stdout) as CallLoggingBans;
}

/** Every ban entry, tagged the way GateFixture.covers names it. */
function ban_entries(bans: CallLoggingBans): string[] {
  return [
    ...bans.db_modules.map((m) => `module:${m}`),
    ...bans.network_modules.map((m) => `module:${m}`),
    ...bans.db_module_prefixes.map((p) => `module-prefix:${p}`),
    ...bans.network_module_prefixes.map((p) => `module-prefix:${p}`),
    ...bans.globals.map((g) => `global:${g}`),
    ...bans.properties.map((p) => `property:${p}`),
    ...bans.named_imports.map((n) => `named-import:${n}`),
    ...bans.syntax.map((id) => `syntax:${id}`),
    ...bans.rules.map((r) => `rule:${r}`),
  ];
}

/** The text a covering fixture's source must contain, so a `covers` tag
 * cannot claim a name the fixture never uses. */
function evidence_for(entry: string): string {
  const [kind, ...rest] = entry.split(':');
  const name = rest.join(':');
  if (kind === 'module') return `'${name}'`;
  if (kind === 'module-prefix') return `'${name}`;
  if (kind === 'rule') return name === 'no-eval' ? 'eval(' : 'new Function(';
  if (kind === 'named-import') return name.split('#')[1] ?? name;
  if (kind === 'syntax') {
    return name === 'reexport-PrismaService'
      ? 'export { PrismaService'
      : 'export * from';
  }
  return name;
}

/** Every `[form: ...]` tag in eslint.config.mjs, one per selector. */
const EXPECTED_FORM_TAGS = [
  'alias',
  'computed-import',
  'default',
  'default-import:@modelcontextprotocol/server',
  'default-import:jose',
  'default-member',
  'default-named-import:@modelcontextprotocol/server',
  'default-named-import:jose',
  'default-reexport:@modelcontextprotocol/server',
  'default-reexport:jose',
  'dynamic:@modelcontextprotocol/server',
  'dynamic:jose',
  'export-all',
  'import-db-driver',
  'import-network-module',
  'import-prisma-dir',
  'import-prisma-service',
  'import-test-file',
  'namespace',
  'raw-registration',
  'repository-ClassDeclaration',
  'repository-ClassExpression',
  'require-db-driver',
  'require-network-module',
  'require-prisma-dir',
  'require-prisma-service',
  'require-test-file',
  'specifier',
  'variable',
  'variable-member',
];

const NRI = '@typescript-eslint/no-restricted-imports';
const NRS = 'no-restricted-syntax';

/** The message a fixture must carry for `form` to count as proved by that
 * form's own rule or selector (eslint.config.mjs tags selector messages
 * with `[form: ...]`). */
function form_evidence(form: string): (m: LintMessage) => boolean {
  // The form is after the last `@`; a scoped package name has one too.
  const at = form.lastIndexOf('@');
  const kind = form.slice(0, at);
  const name = form.slice(at + 1);
  const has = (rule: string, text: string) => (m: LintMessage) =>
    m.ruleId === rule && m.message.includes(text);
  if (kind === 'module') {
    if (name === 'require') return has(NRS, '[form: require-network-module]');
    if (name === 'dynamic') return has(NRS, '[form: import-network-module]');
    if (name === 'computed-dynamic') return has(NRS, '[form: computed-import]');
    // static, export-from, export-all, import-equals: one rule handles all.
    return (m) => m.ruleId === NRI;
  }
  if (kind.startsWith('named-import:')) {
    const [moduleName = '', exportName = ''] = kind
      .slice('named-import:'.length)
      .split('#');
    if (name === 'static') return has(NRI, exportName);
    if (name.startsWith('dynamic-')) {
      return has(NRS, `[form: dynamic:${moduleName}]`);
    }
    return has(NRS, `[form: ${name}:${moduleName}]`);
  }
  return has(NRS, `[form: ${name}]`);
}

function fixtures_on_disk(): string[] {
  return list_source_files(path.join(FIXTURE_ROOT, 'src'))
    .map((f) => path.relative(FIXTURE_ROOT, f).split(path.sep).join('/'))
    .sort();
}

function with_lint(kind: 'rules' | 'clean'): GateFixture[] {
  return GATE_FIXTURES.filter((f) =>
    kind === 'clean' ? f.lint === 'clean' : Array.isArray(f.lint)
  );
}

describe('call-logging lint gates, proved on fixtures [MCP-NFR-OBS-0003]', () => {
  let lint: Map<string, LintMessage[]>;

  beforeAll(() => {
    lint = run_eslint_on_fixtures();
  }, 120_000);

  it('lints every fixture, and every fixture on disk has a manifest entry (non-vacuity)', () => {
    const manifest = GATE_FIXTURES.map((f) => f.file).sort();
    expect(fixtures_on_disk()).toEqual(manifest);
    expect([...lint.keys()].sort()).toEqual(manifest);
    expect(manifest.length).toBeGreaterThanOrEqual(40);
    // A broken config or fixture path that reports nothing cannot pass.
    const errors = [...lint.values()]
      .flat()
      .filter((m) => m.severity === 2).length;
    expect(errors).toBeGreaterThan(0);
    expect(with_lint('rules').length).toBeGreaterThan(0);
    expect(with_lint('clean').length).toBeGreaterThan(0);
  });

  it('every entry of CALL_LOGGING_BANS in eslint.config.mjs has a fixture that names it and is flagged (non-vacuity floor)', () => {
    const entries = ban_entries(read_bans());
    expect(entries.length).toBeGreaterThanOrEqual(60);

    const uncovered = entries.filter((entry) => {
      const fixture = GATE_FIXTURES.find((f) => f.covers?.includes(entry));
      if (fixture === undefined || !Array.isArray(fixture.lint)) return true;
      const source = readFileSync(
        path.join(FIXTURE_ROOT, fixture.file),
        'utf8'
      );
      const flagged = (lint.get(fixture.file) ?? []).some(
        (m) =>
          m.severity === 2 &&
          (fixture.lint as string[]).includes(m.ruleId ?? '')
      );
      return !source.includes(evidence_for(entry)) || !flagged;
    });
    expect(uncovered).toEqual([]);

    // No stale tags: every covers tag names a real ban entry.
    const tags = GATE_FIXTURES.flatMap((f) => f.covers ?? []);
    expect(tags.filter((t) => !entries.includes(t))).toEqual([]);
  });

  it('every no-restricted-syntax selector in eslint.config.mjs has its own [form] tag and a fixture it flags, so deleting any one selector fails this test', () => {
    const stdout = execFileSync(
      process.execPath,
      [RUNNER, '--form-tags', REPO_ROOT],
      { cwd: REPO_ROOT, encoding: 'utf8' }
    );
    const tags = JSON.parse(stdout) as Record<string, string[]>;
    // The config's tags must equal this committed list: deleting a selector
    // removes its tag and fails here; adding one needs a list entry and a
    // fixture it flags.
    expect(Object.keys(tags).sort()).toEqual(EXPECTED_FORM_TAGS);
    expect(tags['']).toBeUndefined();
    // One tag, one selector.
    expect(
      Object.entries(tags).filter(([, selectors]) => selectors.length !== 1)
    ).toEqual([]);

    const flagged = [...lint.values()]
      .flat()
      .filter((m) => m.severity === 2 && m.ruleId === NRS)
      .map((m) => /\[form: ([^\]]+)\]/.exec(m.message)?.[1]);
    const missing = Object.keys(tags).filter((tag) => !flagged.includes(tag));
    expect(missing).toEqual([]);
  });

  it('every import and export form the ADR claims has a flagged fixture (per form, not only per ban entry)', () => {
    const bans = read_bans();
    const required = [
      // Module bans: every import form the Enforcement table lists.
      ...[
        'static',
        'export-from',
        'export-all',
        'import-equals',
        'require',
        'dynamic',
        'computed-dynamic',
      ].map((form) => `module@${form}`),
      // Named-import bans: the static import and both import() forms.
      ...bans.named_imports.flatMap((entry) =>
        [
          'static',
          'default-import',
          'default-named-import',
          'default-reexport',
          'dynamic-member',
          'dynamic-destructure',
        ].map((form) => `named-import:${entry}@${form}`)
      ),
      // PrismaService re-exports: each form the Enforcement table lists.
      ...[
        'specifier',
        'alias',
        'default',
        'default-member',
        'variable',
        'variable-member',
        'namespace',
      ].map((form) => `syntax:reexport-PrismaService@${form}`),
    ];
    expect(required.length).toBeGreaterThanOrEqual(26);

    // A form counts only when the fixture is flagged by that form's own
    // rule or selector, so deleting one selector fails this test even
    // when another selector still flags the same fixture.
    const missing = required.filter(
      (form) =>
        !GATE_FIXTURES.some(
          (f) =>
            f.forms?.includes(form) === true &&
            (lint.get(f.file) ?? []).some(
              (m) => m.severity === 2 && form_evidence(form)(m)
            )
        )
    );
    expect(missing).toEqual([]);
  });

  it.each(with_lint('rules').map((f) => [f.bypass, f] as const))(
    'blocks bypass %s',
    (_name, fixture) => {
      const messages = lint.get(fixture.file) ?? [];
      const reported = new Set(messages.map((m) => m.ruleId));
      for (const rule of fixture.lint as string[]) {
        expect({
          file: fixture.file,
          rule,
          reported: reported.has(rule),
        }).toEqual({ file: fixture.file, rule, reported: true });
      }
    }
  );

  it.each(with_lint('clean').map((f) => [f.bypass, f] as const))(
    'allows %s with zero messages',
    (_name, fixture) => {
      expect(lint.get(fixture.file)).toEqual([]);
    }
  );
});

describe('BaseRepository keeps the client out of reach at compile time [MCP-NFR-OBS-0003]', () => {
  let diagnostics: Map<string, number[]>;

  beforeAll(() => {
    const configPath = path.join(FIXTURE_ROOT, 'tsconfig.json');
    const read = ts.readConfigFile(configPath, (p) => ts.sys.readFile(p));
    const parsed = ts.parseJsonConfigFileContent(
      read.config,
      ts.sys,
      FIXTURE_ROOT
    );
    const checked = GATE_FIXTURES.filter(
      (f) =>
        f.tsc !== undefined ||
        f.file.endsWith('good.repository.ts') ||
        f.file.endsWith('good.client.ts')
    ).map((f) => path.join(FIXTURE_ROOT, f.file));
    const program = ts.createProgram(checked, parsed.options);
    diagnostics = new Map(
      checked.map((file) => {
        const source = program.getSourceFile(file);
        const codes =
          source === undefined
            ? [-1]
            : [
                ...program.getSyntacticDiagnostics(source),
                ...program.getSemanticDiagnostics(source),
              ].map((d) => d.code);
        return [
          path.relative(FIXTURE_ROOT, file).split(path.sep).join('/'),
          codes,
        ];
      })
    );
  }, 120_000);

  const with_tsc = GATE_FIXTURES.filter((f) => f.tsc !== undefined);

  it('has compiler fixtures to check (non-vacuity)', () => {
    expect(with_tsc.length).toBeGreaterThanOrEqual(2);
  });

  it.each(with_tsc.map((f) => [f.bypass, f] as const))(
    'tsc rejects bypass %s',
    (_name, fixture) => {
      const codes = diagnostics.get(fixture.file) ?? [];
      for (const code of fixture.tsc ?? []) {
        expect(codes).toContain(code);
      }
    }
  );

  it.each([
    'src/modules/good/good.repository.ts',
    'src/upstream/good/good.client.ts',
  ])('tsc accepts the compliant fixture %s with zero diagnostics', (file) => {
    expect(diagnostics.get(file)).toEqual([]);
  });
});
