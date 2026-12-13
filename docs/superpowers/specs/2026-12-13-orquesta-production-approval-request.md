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

| Check | Command | Expected | Status |
|-------|---------|----------|--------|
| Unit tests | `npm test` | All pass | 91/91 pass |
| Type checking | `npm run typecheck` | Clean | Clean |
| Pi 1.8.0 lifecycle | `PI_CODING_AGENT_PACKAGE=<pkg> npm run test:pi18` | 2/2 pass | 2/2 pass |
| FAST/STANDARD/DEEP eval | `node tests/evaluation-fast-standard-deep.ts` | 5/5 pass | 5/5 pass |
| Runtime smoke test | `node tests/runtime-smoke-test.ts` | 15/15 pass | 15/15 pass |

## 6. Unresolved Safety Gates (documented, not resolved)

These gates remain **unresolved** and do **not** block this production registration preparation. They must be tracked separately:

### Gate 1: Child Safety-Net
rpiv-todo has no atomic compare-and-set. Arbitrary direct concurrent native mutations cannot be made race-free by the Orquesta adapter. No approved verification path exists.

### Gate 2: Provider Fallback
Dummy `.env` fixture was blocked by CC Safety Net. Cannot bypass. No verification possible.

## 7. What Is NOT Changing

- No global settings changes
- No symlink creation or removal
- No frontmatter modifications on any SKILL.md
- No second runtime, scheduler, or mandatory model calls
- No F4 work
- No `dev`-to-`main` PR
- No migration of memory or context pruning

## 8. Approval Request

**Operator approval needed for:**
1. The 14-skill authorization batch in `~/.pi/agent/orquesta-authorization.json`
2. Production registration entrypoint (`registerOrquestaPiExtensions`)
3. Pi extension at `~/.pi/agent/extensions/orquesta.ts` for normal runtime loading
4. Rollback procedure as documented
5. Acknowledgment that 2 safety gates remain unresolved

**Not requesting:**
- F4 initiation
- `dev`-to-`main` PR
- Changes to Pi settings, symlinks, or global loadout
- Resolution of child safety-net or provider fallback gates
