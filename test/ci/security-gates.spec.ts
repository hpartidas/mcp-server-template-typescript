import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import yaml from 'js-yaml';

/**
 * ADR-MCP-0013 MCP-NFR-SEC-0015 had no tagged test — this closes that gap.
 * Requirement (verbatim): "Every pull request MUST pass Semgrep, the
 * gitleaks secret scan, npm audit at level high and a lint rule banning
 * child_process in src/, and CI MUST run the conformance suite (its
 * unauthenticated checks only, given the CLI's lack of bearer-token
 * support) and Snyk Agent Scan against a running server and publish their
 * results."
 *
 * Reads the REAL `.github/workflows/*.yml` at test time (never a hand-typed
 * copy of their content — see the red-flag on guards that duplicate their
 * own source of truth) and the REAL `eslint.config.mjs` via the project's
 * own ESLint config. Every check is proven both ways: it passes on the real
 * repo state, AND a paired test mutates a CLONE of the parsed structure (or
 * writes a temp file) and shows the SAME check function then fails — a
 * guard never seen to fail is unproven.
 */

const REPO_ROOT = path.resolve(__dirname, '../..');
const WORKFLOWS_DIR = path.join(REPO_ROOT, '.github/workflows');

interface WorkflowStep {
  name?: string;
  run?: string;
  uses?: string;
}

interface WorkflowJob {
  name?: string;
  uses?: string;
  steps?: WorkflowStep[];
}

interface WorkflowFile {
  name?: string;
  jobs?: Record<string, WorkflowJob>;
}

type Workflows = Record<string, WorkflowFile>;

function load_workflows(dir: string): Workflows {
  const files = readdirSync(dir).filter(
    (f) => f.endsWith('.yml') || f.endsWith('.yaml')
  );
  const workflows: Workflows = {};
  for (const file of files) {
    const content = readFileSync(path.join(dir, file), 'utf8');
    workflows[file] = (yaml.load(content) as WorkflowFile | undefined) ?? {};
  }
  return workflows;
}

function all_jobs(
  workflows: Workflows
): { file: string; id: string; job: WorkflowJob }[] {
  const out: { file: string; id: string; job: WorkflowJob }[] = [];
  for (const [file, wf] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(wf.jobs ?? {})) {
      out.push({ file, id, job });
    }
  }
  return out;
}

function has_job_with_id(workflows: Workflows, jobId: string): boolean {
  return Object.values(workflows).some((wf) =>
    Object.prototype.hasOwnProperty.call(wf.jobs ?? {}, jobId)
  );
}

function has_step_run_containing(
  workflows: Workflows,
  needle: string
): boolean {
  return all_jobs(workflows).some(({ job }) =>
    (job.steps ?? []).some((step) => step.run?.includes(needle))
  );
}

/** Deletes one job from a CLONE of `workflows` — never mutates the real
 * parsed data, so every "real" assertion in this file stays independent of
 * fail-proof mutation order. */
function without_job(
  workflows: Workflows,
  file: string,
  jobId: string
): Workflows {
  const clone: Workflows = structuredClone(workflows);
  const jobs = clone[file]?.jobs;
  if (jobs !== undefined) delete jobs[jobId];
  return clone;
}

describe('CI security gates [MCP-NFR-SEC-0015]', () => {
  const workflows = load_workflows(WORKFLOWS_DIR);

  // Both scans run inline (no reusable workflow from another repository),
  // so the check is on the exact command, not a `uses:` reference.
  const SEMGREP_RUN = 'semgrep scan --config p/default --error';
  const GITLEAKS_RUN = 'ghcr.io/gitleaks/gitleaks:';

  it('a Semgrep job runs `semgrep scan ... --error` (sast.yml)', () => {
    expect(has_step_run_containing(workflows, SEMGREP_RUN)).toBe(true);
  });

  it('fails when the Semgrep job is removed from a cloned copy', () => {
    const mutated = without_job(workflows, 'sast.yml', 'semgrep');
    expect(has_step_run_containing(mutated, SEMGREP_RUN)).toBe(false);
  });

  it('a secret-scan job runs the gitleaks image with --exit-code 1 (secret-scan.yml)', () => {
    expect(has_step_run_containing(workflows, GITLEAKS_RUN)).toBe(true);
    expect(has_step_run_containing(workflows, '--exit-code 1')).toBe(true);
  });

  it('fails when the secret-scan job is removed from a cloned copy', () => {
    const mutated = without_job(workflows, 'secret-scan.yml', 'scan');
    expect(has_step_run_containing(mutated, GITLEAKS_RUN)).toBe(false);
  });

  it('the CI security-audit step runs `better-npm-audit audit --level high` (ci.yml)', () => {
    expect(
      has_step_run_containing(workflows, 'better-npm-audit audit --level high')
    ).toBe(true);
  });

  it('fails when the security-audit job is removed from a cloned copy', () => {
    const mutated = without_job(workflows, 'ci.yml', 'security');
    expect(
      has_step_run_containing(mutated, 'better-npm-audit audit --level high')
    ).toBe(false);
  });

  it('the conformance job exists (ci.yml)', () => {
    expect(has_job_with_id(workflows, 'conformance')).toBe(true);
  });

  it('fails when the conformance job is removed from a cloned copy', () => {
    const mutated = without_job(workflows, 'ci.yml', 'conformance');
    expect(has_job_with_id(mutated, 'conformance')).toBe(false);
  });

  it('the Snyk Agent Scan job exists (ci.yml)', () => {
    expect(has_job_with_id(workflows, 'snyk-agent-scan')).toBe(true);
  });

  it('fails when the Snyk Agent Scan job is removed from a cloned copy', () => {
    const mutated = without_job(workflows, 'ci.yml', 'snyk-agent-scan');
    expect(has_job_with_id(mutated, 'snyk-agent-scan')).toBe(false);
  });

  // Non-vacuity floor: prove the loader actually found and parsed real
  // files, so a broken glob/parse silently returning {} could never pass
  // the checks above by having nothing to check.
  it('parsed at least the known workflow files, each with at least one job', () => {
    expect(Object.keys(workflows)).toEqual(
      expect.arrayContaining(['ci.yml', 'sast.yml', 'secret-scan.yml'])
    );
    expect(all_jobs(workflows).length).toBeGreaterThan(0);
  });

  describe('ESLint bans child_process under src/', () => {
    // Shells out to the project's OWN local eslint binary rather than the
    // ESLint Node API: eslint.config.mjs is an ESM file, and loading it via
    // the Node API's dynamic import() inside a CJS Jest test throws "A
    // dynamic import callback was invoked without --experimental-vm-modules"
    // — a real Node/Jest/ESM interaction, not something worth changing how
    // Jest is invoked for. A real child process has no such restriction.
    // `child_process` is banned only under src/ (ADR-MCP-0013
    // MCP-NFR-SEC-0015) — this file is under test/, so using it here is
    // exactly what the rule's own scoping permits.
    //
    // Each probe writes a REAL file on disk (cleaned up in `finally`),
    // inside a directory tsconfig.eslint.json's `include` covers —
    // typescript-eslint's type-aware parser (parserOptions.project)
    // requires the linted file to actually exist and be covered by that
    // include list.
    const ESLINT_BIN = path.join(REPO_ROOT, 'node_modules/.bin/eslint');

    interface EslintCliMessage {
      ruleId: string | null;
    }
    interface EslintCliResult {
      messages: EslintCliMessage[];
    }

    function lint_probe(
      relativePath: string,
      source: string
    ): EslintCliMessage[] {
      const absolute = path.join(REPO_ROOT, relativePath);
      writeFileSync(absolute, source, 'utf8');
      try {
        let stdout: string;
        try {
          stdout = execFileSync(
            ESLINT_BIN,
            [relativePath, '--format', 'json', '--no-warn-ignored'],
            { cwd: REPO_ROOT, encoding: 'utf8' }
          );
        } catch (err) {
          // eslint exits 1 when it finds lint errors — that IS the signal
          // we're reading, not a test-harness failure. Any other failure
          // mode (a crash, a config error) has no `stdout` and rethrows.
          const withStdout = err as { stdout?: string };
          if (typeof withStdout.stdout !== 'string') throw err;
          stdout = withStdout.stdout;
        }
        const results = JSON.parse(stdout) as EslintCliResult[];
        return results.flatMap((r) => r.messages);
      } finally {
        rmSync(absolute, { force: true });
      }
    }

    it('flags a child_process import under src/', () => {
      const messages = lint_probe(
        'src/__eslint_probe_child_process__.ts',
        "import { exec } from 'child_process';\n\nexport function run(): void {\n  exec('ls');\n}\n"
      );
      expect(
        messages.some(
          (m) => m.ruleId === '@typescript-eslint/no-restricted-imports'
        )
      ).toBe(true);
    });

    it('flags a node:child_process import under src/ the same way', () => {
      const messages = lint_probe(
        'src/__eslint_probe_node_child_process__.ts',
        "import { exec } from 'node:child_process';\n\nexport function run(): void {\n  exec('ls');\n}\n"
      );
      expect(
        messages.some(
          (m) => m.ruleId === '@typescript-eslint/no-restricted-imports'
        )
      ).toBe(true);
    });

    describe('raw MCP registration is banned outside ScopedRegistrar [MCP-FR-0008]', () => {
      const RAW_CALLS = [
        'server.registerTool',
        'server.registerResource',
        'server.registerPrompt',
        'server.tool',
        'server.resource',
        'server.prompt',
      ];

      it.each(RAW_CALLS)('flags %s(...) under src/', (call) => {
        const messages = lint_probe(
          'src/__eslint_probe_raw_registration__.ts',
          `export function plant(server: { [k: string]: (...a: unknown[]) => unknown }): void {\n  ${call}('admin.reset', {}, () => undefined);\n}\n`
        );
        expect(messages.some((m) => m.ruleId === 'no-restricted-syntax')).toBe(
          true
        );
      });

      it('does not flag registration through the registrar (positive control)', () => {
        const messages = lint_probe(
          'src/__eslint_probe_registrar_registration__.ts',
          "export function plant(registrar: { register_tool: (...a: unknown[]) => void }): void {\n  registrar.register_tool('widgets.get', {}, () => undefined);\n}\n"
        );
        expect(messages.some((m) => m.ruleId === 'no-restricted-syntax')).toBe(
          false
        );
      });
    });

    it('does NOT flag a child_process import outside src/ (e.g. test/) — positive control proving the rule is src/-scoped, not global', () => {
      const messages = lint_probe(
        'test/ci/__eslint_probe_child_process__.ts',
        "import { exec } from 'child_process';\n\nexport function run(): void {\n  exec('ls');\n}\n"
      );
      expect(
        messages.some(
          (m) => m.ruleId === '@typescript-eslint/no-restricted-imports'
        )
      ).toBe(false);
    });
  });
});
