// Lints the lint-gate fixtures with the ESLint class and the repo's own
// eslint.config.mjs, then prints one JSON array of results on stdout.
//
// Runs as a child process of test/ci/lint-gates.spec.ts because ESLint
// loads eslint.config.mjs with a dynamic import(), which Jest's CommonJS VM
// rejects without --experimental-vm-modules.
//
// Usage: node run-lint-gates.mjs <repo-root> <fixture-root>
//        node run-lint-gates.mjs --bans <repo-root>
//   --bans prints eslint.config.mjs's CALL_LOGGING_BANS export instead, so
//   the spec can require a fixture for every banned name.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { ESLint } from 'eslint';

if (process.argv[2] === '--form-tags') {
  // Every no-restricted-syntax selector in the config, grouped by the
  // `[form: ...]` tag its message carries (untagged ones under "").
  const config = await import(
    pathToFileURL(path.join(process.argv[3], 'eslint.config.mjs')).href
  );
  const tags = {};
  for (const block of config.default) {
    const rule = block?.rules?.['no-restricted-syntax'];
    if (!Array.isArray(rule)) continue;
    for (const entry of rule.slice(1)) {
      const tag = /\[form: ([^\]]+)\]/.exec(entry.message ?? '')?.[1] ?? '';
      tags[tag] = [...new Set([...(tags[tag] ?? []), entry.selector])];
    }
  }
  process.stdout.write(JSON.stringify(tags));
  process.exit(0);
}

if (process.argv[2] === '--bans') {
  const config = await import(
    pathToFileURL(path.join(process.argv[3], 'eslint.config.mjs')).href
  );
  process.stdout.write(JSON.stringify(config.CALL_LOGGING_BANS));
  process.exit(0);
}

const SOURCE_GLOB = '**/*.{ts,tsx,mts,cts}';
const [repoRoot, fixtureRoot] = process.argv.slice(2);
if (repoRoot === undefined || fixtureRoot === undefined) {
  process.stderr.write(
    'usage: run-lint-gates.mjs <repo-root> <fixture-root>\n'
  );
  process.exit(2);
}

const eslint = new ESLint({
  // With overrideConfigFile, the config's `files` globs resolve against
  // cwd, so `src/**` matches the fixture tree's own src/.
  cwd: fixtureRoot,
  overrideConfigFile: path.join(repoRoot, 'eslint.config.mjs'),
  overrideConfig: {
    files: [SOURCE_GLOB],
    languageOptions: {
      parserOptions: {
        project: './tsconfig.json',
        tsconfigRootDir: fixtureRoot,
      },
    },
  },
  errorOnUnmatchedPattern: true,
});

const results = await eslint.lintFiles([`src/${SOURCE_GLOB}`]);
const out = results.map((r) => ({
  file: path.relative(fixtureRoot, r.filePath).split(path.sep).join('/'),
  messages: r.messages.map((m) => ({
    ruleId: m.ruleId,
    severity: m.severity,
    message: m.message,
  })),
}));
process.stdout.write(JSON.stringify(out));
