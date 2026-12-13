# Orquesta Core and Adaptive Workflows — Design

**Status:** Approved core/workflow slice. Skill activation remains a separate, open design item and is not implemented here.

## Goal and scope

Add a small deterministic TypeScript core that helps the existing Pi Lead choose bounded engineering workflows and retain honest progress, without replacing Pi, pi-subagents, or rpiv-todo. The core has no model/provider, filesystem, network, or shell dependency and makes no auxiliary model calls.

Included: independent task dimensions; FAST/STANDARD/DEEP policies; implementation/debugging/research/review/other task kinds; advisory/planning/authorized-execution intent; versioned state transitions; bounded evidence; an opt-in Pi adapter; portable unit/contract tests.

Excluded: memory backends, context pruning/compaction, AEL, provider routing/fallback changes, safety-net changes, global settings/agent edits, mandatory plan files, and F4 work.

## Policy and authority

- **Track** (FAST/STANDARD/DEEP), **task kind**, and **intent** are separate fields. Escalating track or returning to an earlier phase never changes intent or grants tools/authority.
- Research and planning intent cannot imply implementation. `authorized-execution` records explicit user authorization already present in the interaction; it is not minted by a track choice or model-generated state transition. Native tool permissions remain the actual host boundary.
- The Lead handles semantic classification and may recommend or explicitly revise track/kind. Pure policy validates invariants, limits concurrency to three, and supports escalation/reopening with a bounded reason/evidence reference.
- FAST is one low-risk atomic task, with no plan file or child by default. STANDARD records acceptance and tasks in rpiv-todo and verifies when applicable. DEEP handles multi-module/high-impact work with safe handoffs, stable-point review, and at most three concurrent children. Fresh children remain the default.
- Tracks reuse existing roles and pi-subagents lifecycle. Agent-management and session-sharing capabilities remain available; sharing is never enabled automatically. No model/provider switch or second scheduler is introduced.

## State and persistence

rpiv-todo's task list is canonical; Orquesta adds only versioned JSON under each existing task's `metadata.orquesta`, not a shadow DAG or transcript database. Native statuses remain pending/in-progress/completed/deleted. Orquesta distinguishes active, paused, blocked, partial, verified, and finished-unverified as needed; native `completed` alone never means verified, and tasks may finish unverified without forced tests or tool calls.

State is isolated by rpiv-todo's session and branch replay. The parent records child outcomes after return; children cannot write the parent's task state. Updates are immutable and carry a per-task revision. The pure transition function rejects stale expected revisions. The adapter serializes its own writes and checks readback; malformed, stale, or conflicting state is surfaced, never silently reset. rpiv-todo has no atomic compare-and-set: direct native metadata writes can bypass these checks. The adapter must detect/reconcile observable conflicts where possible and must not claim race-free protection against arbitrary concurrent native writes.

## Evidence and completion

Evidence is bounded structured data bound to task ID, pseudonymous workspace ID, acceptance-criterion ID, evidence kind, and code/environment revision. A revision change invalidates affected evidence; stale references cannot verify a task. Evidence kinds support executable checks, research sources, review findings, and other appropriate non-test acceptance. Persist references/outcomes only—never raw commands, output bodies, environment values, user text, or private transcript excerpts.

A successful tool call or Bash exit code is necessary only for checks that use it; neither alone proves an acceptance criterion. The Lead/adapter must associate suitable host-observed evidence with each applicable criterion. `verified` requires current criterion-matched evidence. `finished-unverified` permits honest completion where verification is inapplicable or unavailable; no extra tool call is required merely to change status.

## Pi integration and enforcement boundary

The optional adapter observes, but does not rewrite, host `tool_result` events and delegates task persistence/lifecycle to existing tools. It does not duplicate todo/subagent tools or intercept native calls by default. Direct native todo updates can bypass Orquesta transitions; direct subagent launches can bypass its plan. These remain available existing host powers, not Orquesta guarantees. Tests must demonstrate the bypass boundary and ensure native `completed` without current evidence is reported as finished-unverified, not verified. Any enforcement beyond Orquesta-managed calls must be separately justified.

Session-local writes use revision checks and per-session serialization. Conflicts or stale metadata fail closed and are surfaced; no cross-session/branch merge occurs. The host adapter must not claim atomicity that rpiv-todo does not provide.

## Skill activation boundary

Skill activation is excluded pending the separate compatibility design. The core may consume metadata, but it will not load or inject skill bodies. The final goal remains authorized, task-local loading without global prompt inflation; manual slash invocation is only a temporary fallback. Any implementation must preserve native invocation restrictions, explicit child grants, and trust/quarantine exclusions.

## Verification and rollback

Unit/contract tests cover orthogonal dimensions, intent invariance under escalation, reversible phases, revision/evidence invalidation, non-test evidence, stale/conflicting updates, native-status reconciliation, and concurrency limits. Isolated Pi tests must probe direct native todo/subagent bypass and event observations without changing global config or bypassing the safety net. Run portable CI (`npm ci`, `npm test`, `npm run typecheck`). Report blocked checks rather than weakening controls.

Rollback is omitting the opt-in adapter; native Pi, pi-subagents, and rpiv-todo behavior remains unchanged. No global settings or agent files are modified.
