# Orquesta F3 Production Approval Request

## Summary

This is the **single consolidated production approval request** for F3 (Orquesta Core and Adaptive Engineering Workflows) root-turn and child-subagent skill activation. It packages:

1. The 14-skill authorization batch (initial production loadout)
2. Operator-owned manifest at `~/.pi/agent/orquesta-authorization.json` (portable `~`-prefixed paths)
3. Production registration entrypoint, diagnostics, and rollback procedure
4. Pi extension installed at `~/.pi/agent/extensions/orquesta.ts` for normal Pi runtime loading
5. Catalog reconciliation between live catalog and authorization manifest
6. Runtime smoke test covering skill selection, body reading, workflow execution, prompt overhead, consecutive-task isolation
7. Unresolved safety gates that remain documented but not resolved

## 1. Authorization Batch — 14 Skills

All skills verified against `~/.agents/library` frontmatter and resolved canonical paths. Batch operator approval is allowed — all 14 entries approved together as a single manifest update.

### Group A — Planning & Process (root-turn only)

| # | Skill ID | Canonical Path | Purpose | Scope | Risk |
|---|----------|---------------|---------|-------|------|
| A1 | `canonical-library:anthropos/SKILL.md` | `~/.agents/library/anthropos/SKILL.md` | Axel's behavioral rules — communication style, decision-making, anti-patterns | root-turn | Low |
| A2 | `canonical-library:axel-planning/SKILL.md` | `~/.agents/library/axel-planning/SKILL.md` | Implementation planning — roadmaps, migration plans, architecture proposals | root-turn | Low |
| A3 | `canonical-library:axel-workflow/SKILL.md` | `~/.agents/library/axel-workflow/SKILL.md` | Project scaffolding — CI/CD, pipeline review, branch protection | root-turn | Medium |
| A4 | `canonical-library:cognitive-doc-design/SKILL.md` | `~/.agents/library/cognitive-doc-design/SKILL.md` | Documentation design — READMEs, RFCs, onboarding guides | root-turn | Low |
| A5 | `canonical-library:skill-improver/SKILL.md` | `~/.agents/library/skill-improver/SKILL.md` | Skill quality auditing — audit and upgrade LLM-first skills | root-turn | Low |

### Group B — Collaboration & Delivery (root-turn + child-subagent)

| # | Skill ID | Canonical Path | Purpose | Scope | Risk |
|---|----------|---------------|---------|-------|------|
| B1 | `canonical-library:axel-pr-standards/SKILL.md` | `~/.agents/library/axel-pr-standards/SKILL.md` | PR branching standards from dev | root-turn + child-subagent | Low |
| B2 | `canonical-library:branch-pr/SKILL.md` | `~/.agents/library/branch-pr/SKILL.md` | Gentle AI pull requests with issue-first checks | root-turn + child-subagent | Low |
| B3 | `canonical-library:work-unit-commits/SKILL.md` | `~/.agents/library/work-unit-commits/SKILL.md` | Commit splitting, chained PRs, tests+docs with code | root-turn + child-subagent | Low |
| B4 | `canonical-library:systematic-debugging/SKILL.md` | `~/.agents/library/systematic-debugging/SKILL.md` | Systematic debugging before fixes | root-turn + child-subagent | Low |
| B5 | `canonical-library:testing-strategy/SKILL.md` | `~/.agents/library/testing-strategy/SKILL.md` | Test strategy — coverage plan, TDD, architecture | root-turn + child-subagent | Low |
| B6 | `canonical-library:verification-before-completion/SKILL.md` | `~/.agents/library/verification-before-completion/SKILL.md` | Completion verification before claiming done | root-turn + child-subagent | Low |

### Group C — Implementation Support (child-subagent only)

| # | Skill ID | Canonical Path | Purpose | Scope | Risk |
|---|----------|---------------|---------|-------|------|
| C1 | `canonical-library:database-schema-design/SKILL.md` | `~/.agents/library/database-schema-design/SKILL.md` | Database schema design — SQL/NoSQL schemas, indexing, migrations | child-subagent | Medium |
| C2 | `canonical-library:security-best-practices/SKILL.md` | `~/.agents/library/security-best-practices/SKILL.md` | Security best practices — HTTPS, CORS, XSS, SQLi, CSRF, rate limiting | child-subagent | Medium |
| C3 | `canonical-library:typescript-expert/SKILL.md` | `~/.agents/library/typescript-expert/SKILL.md` | TypeScript/JavaScript expertise — monorepo, migration strategies | child-subagent | Low |

**31 eligible candidates are excluded from initial loadout** — see `docs/superpowers/specs/2026-12-13-orquesta-authorization-inventory.md` for full list and rationale.

## 2. Manifest File

**Path:** `~/.pi/agent/orquesta-authorization.json`

**Schema:** `{ version: number; entries: SkillAuthorizationEntry[] }`

Each entry: `{ id, name, canonicalPath, scopes: string[], description: string, version: number }`

Fields `source`, `nativeInvocation`, `invocationRestriction`, `createdAt`, `updatedAt` are **not** in manifest entries — they are validated from live resolved `SkillMetadata` at evaluation time (fails closed on mismatch).

The manifest uses portable `~`-prefixed canonical paths resolved against `os.homedir()` at evaluation time. `validateManifest()` returns `true`.

## 3. Authorization Reload & Reconciliation

### Manifest Reload

`getAuthorizationManifest()` is called per-run by both adapters (`before_agent_start` for root-turn, `tool_call` for child-subagent). Each invocation re-reads and re-validates `~/.pi/agent/orquesta-authorization.json` from disk — no Pi restart required for manifest changes to take effect.

### Catalog-to-Manifest Reconciliation

`reconcileManifest()` in `src/orquesta/authorization.ts` compares live catalog skills against the manifest:
- Returns unauthorized new skills (eligible for activation but not yet in manifest)
- Default-deny: none are automatically authorized — operator must explicitly approve each

`SkillCatalog.reconcile()` and `SkillRouter.reconcile()` detect catalog drift (new, removed, changed skills) since last refresh — used for incremental catalog lifecycle tracking.

## 4. Production Registration

### Entrypoint

`src/orquesta/pi-registration.ts` — `registerOrquestaPiExtensions` wires both adapters as Pi extensions:

- `registerPiRootSkillActivationHook` — `before_agent_start` event (root-turn)
- `registerPiSubagentSkillOverrideHook` — `tool_call` event (child-subagent)

Both require `getAuthorizationManifest()` callback. Undefined manifest → default-deny.

### Pi Extension (loaded by normal Pi runtime)

`~/.pi/agent/extensions/orquesta.ts` — Pi extension default factory imported and invoked by Pi's standard extension discoverer/loader from `~/.pi/agent/extensions/`. It:
1. Resolves Pi release path from `install/current-version`
2. Imports Orquesta modules from `~/Developer/axel-harness/src/`
3. Creates the skill catalog and router from `~/.agents/library`
4. Reads manifest per-call from `~/.pi/agent/orquesta-authorization.json`
5. Calls `registerOrquestaPiExtensions` to wire both adapters

Loaded automatically by Pi's extension loader (same discovery mechanism as `codex-usage-widget.ts`).

### Configuration Changes Required

None to `~/.pi/agent/settings.json`, symlinks, frontmatter, or global loadout. The manifest file and extension are the only new production artifacts.

### Diagnostics

- Missing manifest → default-deny (no skill metadata injected)
- Manifest validation failure → default-deny
- Skill not authorized → default-deny with reason logged
- Wrong scope → denied
- Expired entry → denied
- Live metadata mismatch (source, disableModelInvocation, nativeInvocation, invocationRestriction) → denied at evaluation time

### Rollback Procedure

1. **Immediate**: Remove or rename `~/.pi/agent/orquesta-authorization.json` → all activation becomes default-deny. No settings/symlink changes to revert.
2. **Selective**: Remove individual entries from manifest → those skills revert to default-deny.
3. **Full**: Host does not call `registerOrquestaPiExtensions` → Pi behavior unchanged.

## 5. Verification Plan

| Check | Command | Result |
|-------|---------|--------|
| Node unit suite | `npm test` | 93/93 |
| Bun unit suite | `bun run test:unit` | 93/93 |
| Type checking | `npm run typecheck` | Clean |
| Pi 1.8.0 lifecycle | `PI_CODING_AGENT_PACKAGE=<pkg> npm run test:pi18` | 2/2 |
| Synthetic provider fallback | `PI_CODING_AGENT_PACKAGE=<pkg> npm run test:provider-fallback` | 1/1; isolated, no external request or credentials |
| Deterministic FAST/STANDARD/DEEP cases | `node --experimental-strip-types tests/evaluation-fast-standard-deep.ts` | 5/5; not model-backed |
| Runtime smoke | `node --experimental-strip-types tests/runtime-smoke-test.ts` | 15/15; offline |
| Bounded authenticated model evaluation | `openai-codex/gpt-6-luna` | 4/4 classification/evidence cases; not a general quality claim |
| Controlled child integration | Pi 1.8.0 reviewer child, fresh/read-only | Authorized skill injected; required Safety Net and native `read` preflight passed; no edits or commands |
| Clean-checkout hybrid verification | Detached worktree from committed branch | Bun 93/93; Node 93/93; Pi lifecycle 2/2; provider fallback 1/1; typecheck clean |
| Production Pi startup | `pi --help` | Orquesta extension auto-loaded and catalog baseline logged; separate controlled session exercised child launch |

## 6. Consolidated F3 Decision — Implementation Verified; Publication Pending

### Catalog watcher failure (#93)

The failing assertion was `tests/catalog.test.ts:175`: no watcher-driven change reached the listener. On macOS, `fs.watch()` can return before its FSEvents backend is ready; the test writes immediately after catalog creation, inside that startup gap. The correction schedules the existing debounced full reconciliation once watcher setup succeeds. This catches startup-gap writes without retries, a longer timeout, or weakened assertions. `npm test` passed 91/91 in 10 consecutive post-fix runs.

### Child safety-net — verified for controlled local children; native-todo race remains a follow-up

The installed extension now registers CC Safety Net as a required child extension for the active Pi session, with `requireForAllRunners: true`; if the installed package or global package configuration is absent, child skill activation fails closed. The child policy separately verifies the effective native `read` allowlist and exact canonical skill-path resolution. A controlled, read-only reviewer child loaded the authorized `verification-before-completion` skill and completed its review without executing commands or changing files.

This does not make Orquesta the host-wide mutation boundary. rpiv-todo still exposes no atomic compare-and-set (CAS); Orquesta serializes only its own adapter writes, while arbitrary direct concurrent native-todo mutations remain outside that serialization and can race or overwrite state. This residual native-todo compare-and-set limitation is accepted as a non-blocking F3 follow-up; do not claim race-freedom.

### Provider fallback — verified with an isolated synthetic-provider harness

Added `tests/provider-fallback-synthetic.test.mjs` and the `test:provider-fallback` script. It loads the installed `pi-model-fallback` extension through Pi 1.8.0's supported SDK, uses two registered synthetic providers, sends a synthetic HTTP 429 to the source, and confirms the target responds. Temporary settings, fallback configuration, and auth path are confined to a temporary directory; no `.env`, production credentials, or external provider request is used. The focused test passed 1/1.

### Normal runtime and model evaluation — locally verified

The authorized installed extension at `~/.pi/agent/extensions/orquesta.ts` now watches the catalog from `session_start`, disposes catalog/router/observer resources on shutdown, registers the Orquesta state-transition tool and host-observed evidence hooks, and provides a child policy resolver based on Pi's effective launch contract. Safety Net inheritance is registered through `pi-subagents`' required-child-extension API rather than inferred from ambient-extension settings; native `read` permission is checked separately. A Pi 1.8.0 startup and a controlled read-only reviewer child exercised the normal extension and child path.

A bounded four-case model-backed classification/evidence check passed 4/4 on the already authenticated `openai-codex/gpt-6-luna` model. The existing deterministic FAST/STANDARD/DEEP evaluation remains 5/5 and was not tuned. GPT-6.2 Sol was not retried or selected as a substitute. This small model sample is integration evidence, not a general model-quality claim.

**External-change boundary:** the installed extension is outside the repository and was changed under the explicit authorization in this request. No global settings, manifest, native permission, skill frontmatter, or symlink was changed.

**Decision:** F3 implementation gates are verified locally and from a clean checkout; F4 is not started. The workflow provisions official Pi 1.8.0 and `pi-model-fallback` 0.6.2 from the committed `ci/pi-runtime` lockfile and exports their package roots dynamically. GitHub CI status remains pending until the implementation PR runs; no PR has been opened or merged.

## 7. What Is NOT Changing

- No global settings changes
- No symlink creation or removal
- No frontmatter modifications on any SKILL.md
- No second runtime, scheduler, or mandatory model calls
- No F4 work
- No `dev`-to-`main` PR
- No migration of memory or context pruning

## 8. Approval Request

The 14-skill manifest and extension entrypoint were previously approved. This document records current blockers rather than requesting those approvals again.

**Before publication:**

1. Open the implementation PR to `dev` after clean-checkout verification; wait for GitHub CI before considering merge.
2. Do not open the `dev`-to-`main` phase PR until all F3 gates pass; do not start F4.

The native-todo CAS limitation remains an accepted follow-up risk: direct concurrent mutations outside Orquesta's adapter may race. It is not a claim of race-freedom and does not authorize native-permission changes.

## 9. F3.1 — On-Demand Discovery Within One Continuous Run

Pi 1.8.0 supports `before_agent_start` task-local prompt metadata but does not expose a supported per-turn hook for phase-aware prompt mutation. F3.1 therefore does not change prompt sections, system prompts, or Pi internals. The existing `orquesta` tool accepts `action: "discover-skills"` with a concise `query` and an optional `taskId`; when task state is available, its track, kind, intent, and phase inform retrieval, while workspace identity is always checked. No separate tool is registered.

The operation reuses F2 BM25 ranking and Orquesta task state. It uses the current task's track, kind, intent, and phase as retrieval context, validates workspace ownership, and rechecks the live skill identity, canonical path, invocation metadata, and the current root-turn authorization manifest. It returns at most three name/description/path references per call and five unique references per task; full skill bodies are never returned. Discovery abstains unless Pi's native `read` tool is callable. Explicit Pi `disable-model-invocation: true` skills remain ineligible. The Lead may read an eligible reference through Pi's native `read` tool; this is on-demand file reading, not a claim that Pi registered a new `/skill:name` command.

Successful native reads and previously returned skill identities are tracked in bounded, in-memory session/workspace/task ledgers so discovery abstains instead of repeating recommendations or suggesting already-read files. Queries are limited to 512 characters; weak matches, ambiguity, or missing authorization abstain. Task state adds ranking context when a valid taskId is supplied; a taskless query uses the explicit query and validated workspace only. The operation is optional: phase transitions already return the current Orquesta state (including phase/track), and never trigger routing or a discovery call themselves. FAST tasks incur no F3.1 router work unless the Lead explicitly requests discovery.

**Verification:** Pi 1.8.0 synthetic-provider integration completed discovery, native `read`, and a final response in one continuous agent run (three normal provider requests; no auxiliary model calls or external credentials). The deterministic F2 baseline remained 5/5, including FAST; a new FAST phase-transition check confirmed zero additional discovery-router calls. Node and Bun unit suites passed 97/97, Pi lifecycle passed 3/3, typecheck was clean, and runtime smoke passed 15/15. This validates the bounded integration path, not a general skill-quality claim.

**Native semantics boundary:** F3.1 returns authorized references and relies on Pi's ordinary reader; Pi's `/skill:name` expansion still applies only to skills loaded by Pi's resource loader. F3.1 does not add those library-only skills to the native command catalog, bypass explicit manual-only frontmatter, or inject prompt content.

**Not requested:**

- F4 initiation
- A `dev`-to-`main` PR before all F3 gates pass
- Changes to Pi settings, symlinks, or global loadout
- Disabling CC Safety Net or bypassing native permissions
