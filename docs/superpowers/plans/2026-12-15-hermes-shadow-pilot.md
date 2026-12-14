# Hermes Shadow Pilot Implementation Plan

> **For agentic workers:** This plan is executed inline under the operator's explicit request; do not commit or push.

**Goal:** Run an isolated Hermes 0.13.0 shadow evaluation behind a workspace-scoped, read-only adapter, then deliver a production recommendation without changing production.

**Architecture:** Pin Hermes in the isolated Pi 1.8.0 CI runtime. Register only one adapter-backed search tool using Hermes's native search function and a trusted-runtime-derived opaque workspace scope. Keep synthetic data in in-memory SQLite; evaluate the full native lifecycle separately only after the read-only gates pass.

**Tech Stack:** Hermes 0.13.0, Pi 1.8.0, Node 26, Bun 1.3.14, SQLite FTS5, TypeScript.

**Spec:** `docs/superpowers/specs/2026-12-15-hermes-shadow-pilot.md`

## Global Constraints

- Preserve the real MemCtx vault and global/production configuration; do not migrate, replace, or switch production.
- Do not add a fork, task database, orchestration engine, or F5 mechanism.
- Use synthetic fixtures only; fail closed on missing, mismatched, ambiguous, or symlinked workspace identities.
- Do not expose unscoped search, automatic writes, session indexing, or auxiliary inference in search-only mode.
- Keep F3.1 on-demand `discover-skills` and native `read` authorization behavior unchanged.

---

### Task 1: Pin Hermes in isolated runtime

**Files:**

- Modify: `ci/pi-runtime/package.json`
- Modify: `ci/pi-runtime/package-lock.json`
- Modify: `.github/workflows/ci.yml`

**Interfaces:**

- The isolated Pi runtime provides `pi-hermes-memory@0.13.0` to integration tests; production installations remain untouched.

- [x] Add exact Hermes 0.13.0 dependency to the isolated runtime.
- [x] Extend CI's installed-package version assertions to Hermes 0.13.0.
- [x] Run npm lock validation and confirm Pi remains exactly 1.8.0.

### Task 2: Add deterministic scoped search adapter and synthetic tests

**Files:**

- Create: `src/memory/hermes-scope.ts`
- Create: `src/memory/hermes-search-adapter.ts`
- Create: `tests/hermes-search-adapter.test.ts`

**Interfaces:**

- `resolveWorkspaceScope(context: unknown): { workspaceId: string; projectKey: string }` derives scope only from trusted runtime `cwd` and throws on invalid identity.
- `registerScopedMemorySearchTool(pi, schema, search)` registers exactly one bounded tool; `search` is Hermes's native search function.
- Tool arguments contain only query/limit. Any extra identity or target field fails closed.

- [x] Add regression tests for missing/non-directory/symlink roots, forged scope, same-basename workspaces, and cross-workspace search.
- [x] Add a synthetic in-memory Hermes FTS5 fixture and read-only write counter.
- [x] Implement only the minimum adapter needed to pass tests.
- [x] Run the focused tests under Node and Bun, plus typecheck.

### Task 3: Verify Pi 1.8.0 lifecycle and search-only invariants

**Files:**

- Create: `tests/hermes-shadow-pi18.test.mjs`
- Modify: `package.json`
- Modify: `.github/workflows/ci.yml`

**Interfaces:**

- The test constructs an isolated Pi agent session with the scoped adapter and synthetic provider; it does not load Hermes's full extension or inspect the real vault.

- [x] Run a synthetic Pi agent run that calls only scoped `memory_search`.
- [x] Assert no unscoped/session/write tools are registered, no auxiliary completion occurs, and fixture rows are unchanged after searches.
- [x] Assert zero cross-workspace leakage and correct abstention on negative queries.
- [x] Retire the exposed historical set; evaluate a fresh independent holdout without tuning retrieval code (recall@5 >= 0.75).
- [x] Run the Pi 1.8.0 lifecycle test command.

### Task 4: Evaluate native capture and lifecycle mechanisms in isolation

**Files:**

- Create: `tests/hermes-lifecycle-pi18.test.mjs`
- Create: `docs/superpowers/reports/2026-12-15-hermes-lifecycle-evaluation.md`

**Interfaces:**

- This evaluation uses a temporary synthetic agent directory, synthetic session data, and explicit feature flags; it cannot access the real vault or production configuration.

- [x] After Task 3 gates pass, test native capture and background-review/compact-flush cancellation; record that Hermes has no separate idle-recap timer.
- [x] Exercise retention, consolidation dispatch/chunking, provenance, deduplication, and sensitive/untrusted handling; explicitly leave semantic-summary quality unverified.
- [x] Measure installed package disk footprint and standalone test-process RSS; record temporary writes and that no model/subprocess was invoked.
- [x] Do not load the full extension in search-only mode; record automatic indexing/capture and inference as unverified production risks.

### Task 5: Produce the consolidated production recommendation

**Files:**

- Create: `docs/superpowers/reports/2026-12-15-hermes-production-recommendation.md`

**Interfaces:**

- Report summarizes only verified evidence from the prior comparison, scoped pilot, and lifecycle evaluation.

- [x] Include retrieval metrics, holdout limitations, lifecycle findings, measured resources, and residual risks in the consolidated recommendation.
- [x] Describe a reversible migration and rollback sequence without performing either.
- [x] State explicitly that production backend selection, real-vault migration, global setting changes, and F5 remain unapproved.
- [x] Run the final report/diff/diagnostic pass; leave all changes uncommitted.
