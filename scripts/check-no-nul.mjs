#!/usr/bin/env node
/**
 * CI guard: fail if any TypeScript source under `src/` contains a raw NUL byte
 * (U+0000).
 *
 * Why this exists: a single NUL byte makes Git classify the whole file as
 * binary, so it silently drops out of every textual diff (the file never gets
 * reviewed), and Prettier/ESLint skip it. A NUL that sneaks into a string
 * literal — e.g. as an accidental delimiter — is therefore invisible to the
 * normal review + lint pipeline. This check closes that gap deterministically.
 *
 * If you genuinely need a NUL character at runtime (e.g. a collision-resistant
 * hash delimiter), write it as the escape sequence '\u0000' in the source — it
 * is byte-identical at runtime but keeps the file plain text and diffable.
 *
 * Fast: pure fs walk, no dependencies. Wired into the CI "Lint" job.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = 'src';
const offenders = [];

/** @param {string} dir */
function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full);
    } else if (full.endsWith('.ts')) {
      const buf = readFileSync(full);
      const idx = buf.indexOf(0);
      if (idx !== -1) {
        offenders.push({ file: full, index: idx });
      }
    }
  }
}

walk(ROOT);

if (offenders.length > 0) {
  console.error(
    'NUL byte(s) found in TypeScript source (makes files binary / unreviewable):'
  );
  for (const { file, index } of offenders) {
    console.error(
      `  ${file} (first NUL at byte offset ${index}) — use the '\\u0000' escape instead`
    );
  }
  process.exit(1);
}

console.log(`check-no-nul: OK — no NUL bytes in ${ROOT}/**/*.ts`);
