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
| Node unit suite | `npm test` | 91/91 on 10 consecutive post-fix runs |
| Bun unit suite | `bun run test:unit` | 91/91 |
| Type checking | `npm run typecheck` | Clean |
| Pi 1.8.0 lifecycle | `PI_CODING_AGENT_PACKAGE=<pkg> npm run test:pi18` | 2/2 |
| Deterministic FAST/STANDARD/DEEP cases | `node --experimental-strip-types tests/evaluation-fast-standard-deep.ts` | 5/5; not model-backed |
| Runtime smoke | `node --experimental-strip-types tests/runtime-smoke-test.ts` | 15/15; offline |
| Production Pi startup | `pi --help` | Orquesta extension auto-loaded and catalog baseline logged; no user model turn exercised |

## 6. Consolidated F3 Decision — Not Production-Ready

### Catalog watcher failure (#93)

The failing assertion was `tests/catalog.test.ts:175`: no watcher-driven change reached the listener. On macOS, `fs.watch()` can return before its FSEvents backend is ready; the test writes immediately after catalog creation, inside that startup gap. The correction schedules the existing debounced full reconciliation once watcher setup succeeds. This catches startup-gap writes without retries, a longer timeout, or weakened assertions. `npm test` passed 91/91 in 10 consecutive post-fix runs.

### Child safety-net — unresolved

rpiv-todo exposes no atomic compare-and-set. Orquesta serializes its own adapter writes, but arbitrary direct concurrent native todo mutations remain outside that serialization and can race or overwrite state. No safe test can establish race-freedom without the primitive or a host-wide mutation boundary.

**Practical alternatives:** add native CAS/transaction support in rpiv-todo (out of this frozen scope), or explicitly authorize a host policy that prevents all competing native mutations. Existing native permissions must not be bypassed.

### Provider fallback — unresolved

The previously used dummy `.env` fixture was denied by CC Safety Net; it was not bypassed. A follow-up isolated Node import of the installed `pi-model-fallback` TypeScript entrypoint stopped with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` because Node does not strip TypeScript inside `node_modules`. No supported isolated provider-fallback test harness was established; no live provider request was made.

**Practical alternatives:** provide/use a supported Pi ExtensionRunner-based synthetic-provider test harness with temporary project-local config and no `.env` or credentials, or obtain a test procedure from the extension maintainer. Do not disable CC Safety Net or use production credentials for a fixture.

### Normal runtime and model evaluation — incomplete

The normal `pi --help` startup auto-loaded `~/.pi/agent/extensions/orquesta.ts` and logged catalog initialization. Source inspection shows that entrypoint never calls `catalog.watch()` and omits `resolveAgentPolicy` when calling `registerOrquestaPiExtensions`; therefore runtime catalog updates and child-subagent skill augmentation are not active. Root-turn hook registration is present, but no live model turn was made. The existing 5-case evaluation is deterministic/offline, not model-backed. The previously blocked GPT-6.2 Sol path remains unused; no provider substitution or OAuth retry was attempted.

**External-change boundary:** fixing the installed extension requires modifying `~/.pi/agent/extensions/orquesta.ts`, outside this repository. No such change was made. The operator must explicitly authorize an update to that file and provide an approved live-model/test path before those gates can be closed.

**Decision:** do not claim F3 complete, do not merge the dev-to-main phase PR, and do not start F4. The implementation PR to `dev` remains gated on runtime wiring and supported verification evidence; no PR was opened or merged in this turn.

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

**Before production readiness:**

1. Explicitly authorize changes to the installed extension at `~/.pi/agent/extensions/orquesta.ts` to start catalog watching and supply a valid host policy resolver for child calls.
2. Provide a supported isolated provider-fallback test path with synthetic providers and no `.env` or production credentials.
3. Resolve the child safety-net through native atomic CAS or an explicitly approved host-wide mutation boundary.
4. Provide an approved live-model path for the bounded evaluation without retrying or substituting the blocked GPT-6.2 Sol route.

**Not requested:**

- F4 initiation
- A `dev`-to-`main` PR before all F3 gates pass
- Changes to Pi settings, symlinks, or global loadout
- Disabling CC Safety Net or bypassing native permissions
