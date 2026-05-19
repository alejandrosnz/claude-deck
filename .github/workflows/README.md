# GitHub Actions Workflows

This directory contains four workflow files that cover the full development lifecycle of the plugin.

---

## `ci-quality-gate.yml` — Shared quality gate

**Trigger:** `workflow_call` (called by `push.yml`, `pr.yml`, and `release.yml`).

**Steps:**
1. Checkout
2. Setup Node.js 20
3. `npm ci`
4. Typecheck (`tsc --noEmit`)
5. Lint (ESLint)
6. Format check (Prettier)
7. Test (Vitest)
8. Build (`npm run build`) — compiles `plugin.ts` → `bin/plugin.js` via Rollup
9. Verify ESM output — asserts `bin/plugin.js` starts with `import` (not a CJS bundle)

This is the single source of truth for CI quality checks. Never duplicate these steps in other workflows — always call this file.

---

## `push.yml` — Push to master

**Trigger:** every push to the `master` branch.

**Steps:** calls `ci-quality-gate.yml`.

No artifact is produced. Acts as a sanity check that `master` always compiles cleanly after a merge.

---

## `pr.yml` — Pull Request

**Trigger:** any pull request targeting any branch.

**Jobs:**
1. `ci` — calls `ci-quality-gate.yml`
2. `beta` (runs after `ci`) — patches root `package.json` version to `X.Y.Z-beta<PR number>`, packages the plugin bundle via `npm run package`, uploads the `.streamDeckPlugin` zip as a workflow artifact (retained for 14 days)

The beta artifact lets reviewers install and test the exact build from the PR directly on hardware, without having to clone and build locally.

---

## `release.yml` — Release

**Triggers:**
- Push of a version tag matching `v*.*.*` (e.g. `v1.2.3`)
- Manual dispatch via the GitHub Actions UI (input: the version tag to release)

**Jobs:**
1. `ci` — calls `ci-quality-gate.yml`
2. `release` (runs after `ci`):
   - Resolve version tag (from git ref or manual input)
   - Patch all three version files: root `package.json`, plugin `package.json`, `manifest.json`
   - `npm ci`
   - Package bundle via `npm run package`
   - Create GitHub Release with auto-generated notes and the `.streamDeckPlugin` bundle attached

This is the only workflow that publishes a production artifact. Requires `contents: write` permission.

---

## Summary

| Workflow | Trigger | Artifact |
|---|---|---|
| `ci-quality-gate.yml` | `workflow_call` only | None (reusable) |
| `push.yml` | Push to `master` | None |
| `pr.yml` | Pull request | Beta `.streamDeckPlugin` (14-day artifact) |
| `release.yml` | Version tag / manual dispatch | Release `.streamDeckPlugin` (GitHub Release asset) |
