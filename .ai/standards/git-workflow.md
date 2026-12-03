# Git Workflow Standards

## Purpose

This document defines the git workflow for servers made from this template. Every change goes through a short-lived branch and a pull request into `main`, so history stays clean and every change passes CI before it lands.

## Branching Strategy (Trunk-Based)

`main` is the only long-lived branch. It is always releasable: every push to `main` runs semantic-release, which tags a new version and publishes a GitHub Release when the commits call for one.

Work happens on a short-lived branch cut from `main`, with one of these prefixes:

| Prefix      | Use                                                |
| ----------- | -------------------------------------------------- |
| `feature/`  | New features (e.g., `feature/add-widget-search`)   |
| `fix/`      | Bug fixes (e.g., `fix/pagination-cursor`)          |
| `refactor/` | Refactoring with no behavior change                |
| `docs/`     | Documentation only                                 |
| `chore/`    | Maintenance, dependencies, configuration           |
| `test/`     | Adding or updating tests                           |
| `ci/`       | CI workflow changes                                |
| `perf/`     | Performance improvements                           |
| `hotfix/`   | Urgent production fixes                            |

If you deploy through staging environments, promote a released version (a tag) through them. Do not keep long-lived `develop` or `uat` branches.

## Daily Workflow

```bash
# 1. Start from an up-to-date main
git checkout main
git pull origin main

# 2. Create a branch
git checkout -b feature/my-feature

# 3. Commit (WIP commits are fine, they are squashed on merge)
git commit -m "feat: add widget search"

# 4. Keep the branch current
git fetch origin
git rebase origin/main

# 5. Push and open a PR into main
git push -u origin feature/my-feature
gh pr create --base main --fill

# 6. After CI passes (and review, if your repository requires it)
gh pr merge --squash --delete-branch
```

## Before Creating a PR

```bash
npm run validate   # NUL check, lint, format check, type check
npm test           # unit and e2e tests with the 100% coverage gate
```

## PR Checklist

```
[ ] Tests pass and coverage stays at 100%
[ ] No lint errors or warnings
[ ] TypeScript compiles without errors
[ ] Code follows CLAUDE.md and the standards in .ai/
[ ] Database migrations included if the schema changed
[ ] Documentation updated in the same PR (README, ADRs, .env.example)
[ ] No secrets or credentials committed
[ ] Defence tests shown to fail with the mechanism removed (CLAUDE.md § Tests)
```

## PR Description Template

```markdown
## Summary

Brief description of what this PR does.

## Changes

- List of specific changes made

## Testing

How was this tested? What scenarios were covered?

## Related Issues

Closes #123 (if applicable)
```

## Commit Message Convention

Commits follow [Conventional Commits](https://www.conventionalcommits.org/). The squash commit on `main` is what semantic-release reads, so the PR title must follow the format too.

```
<type>[optional scope][!]: <short description>

[optional body]

[optional footer, e.g. BREAKING CHANGE: ... or Closes #123]
```

| Type       | Release | Description                             |
| ---------- | ------- | --------------------------------------- |
| `feat`     | minor   | New feature                             |
| `fix`      | patch   | Bug fix                                 |
| `perf`     | patch   | Performance improvement                 |
| `refactor` | patch   | Code refactoring (no functional change) |
| `test`     | none    | Adding or updating tests                |
| `docs`     | none    | Documentation changes                   |
| `chore`    | none    | Maintenance, dependencies, configs      |
| `ci`       | none    | CI workflow changes                     |

A `!` after the type, or a `BREAKING CHANGE:` footer, releases a major version.

Examples:

```
feat(widgets): add a search tool
fix: reject an expired requestState
refactor: extract the pagination cursor codec
chore(deps): update dependencies
```

Rules:

- Imperative mood: "add feature", not "added feature"
- First line under 72 characters

## Protecting main

Recommended repository ruleset for `main`:

- Require a pull request before merging (squash merge only)
- Require the CI, Semgrep and gitleaks status checks to pass
- Require linear history
- Block force pushes and deletion

| Action                           | Allowed | Not Allowed |
| -------------------------------- | ------- | ----------- |
| Direct commit to main            |         | ❌          |
| PR without CI passing            |         | ❌          |
| Force push to main               |         | ❌          |
| Short-lived branch from main     | ✅      |             |
| Squash merge into main           | ✅      |             |
| Rebase your branch before the PR | ✅      |             |
