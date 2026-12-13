# Orquesta Core and Adaptive Workflows — Design

**Status:** Proposed core/workflow slice for review. Skill activation is a separate, open design item; no activation implementation is covered here.

## Goal

Add a small deterministic Orquesta core that helps the existing Pi Lead choose a bounded engineering workflow and retain auditable progress, without replacing Pi, pi-subagents, or rpiv-todo.

## Scope

- TypeScript policy/state code independent of Pi, providers, and persistence.
- FAST, STANDARD, and DEEP workflow policies and the initial `implement`, `debug`, `research`, and `review` tracks.
- An optional Pi adapter that delegates lifecycle to existing `pi-subagents` and task persistence to the already-installed `rpiv-todo` tool.
- Host-observed evidence and explicit partial/blocked/verified outcomes.
- Portable unit and contract tests; isolated Pi integration tests where existing safety controls permit.

Not included: memory backends, context pruning/compaction, AEL, provider routing/fallback changes, safety-net changes, automatic installation into global Pi settings, or F4 work.

## Architecture

1. **Core (`src/orquesta/`)**: pure policy functions, workflow/task types, schema validation, and immutable state transitions. It performs no model, filesystem, network, shell, or Pi calls.
2. **Pi adapter (`extensions/orquesta/`)**: opt-in glue only. It maps host events/tools to core ports and invokes the existing `todo` and `subagent` tools when requested. It does not create a second scheduler or agent runtime.
3. **Persistence**: rpiv-todo's task list is canonical. Orquesta stores only a versioned JSON value under each existing task's `metadata.orquesta`; it does not keep a parallel task DAG or transcript database. Unsupported/malformed metadata fails closed with a diagnostic rather than being silently reset.
4. **Session boundaries**: rpiv-todo's existing per-session, branch-aware replay remains authoritative. The parent session owns its tasks and records child outcomes after they return. Children do not write to the parent's task state, and Orquesta does not merge state across sessions or branches.
5. **Host integration**: existing Pi tool results are observed, not rewritten. Persist only bounded references and outcome fields such as tool-call ID, tool name, error status, and Bash exit code; do not persist raw commands, tool output, or user text as evidence.

The core has no provider/model dependency and makes no auxiliary model calls. The Lead remains responsible for semantic classification and may explicitly override a suggested track or depth. The core validates hard limits and state transitions.

## Workflow policy

- **FAST**: one low-risk, atomic task; no plan file or child by default; run a focused check when applicable.
- **STANDARD**: bounded multi-step work; persist acceptance criteria and tasks in rpiv-todo; verify before marking complete.
- **DEEP**: multi-module, high-impact, or independently parallelizable work; explicit acceptance criteria, safe handoffs, review at stable milestones, and no more than three concurrent children.
- Fresh child context remains the default. Existing role/capability limits, worker/reviewer/scout definitions, agent-management tools, and session-sharing capabilities remain unchanged; sharing is never enabled automatically.
- Track policies reuse existing roles and native subagent lifecycle. They do not rewrite agent definitions or choose a different provider/model.

## State and evidence

rpiv-todo keeps its native pending/in-progress/completed status. Orquesta metadata additionally distinguishes `blocked`, `partial`, and `verified`; only a verified task may be mapped to native `completed`. Completion requires evidence references to successful host-observed tool results for applicable acceptance checks. A child reporting `completed`, a model assertion, or an error-free result without a recognized success field is not sufficient evidence. Unknown evidence remains unverified.

All persisted values must be JSON-serializable, schema-versioned, and updated immutably. No evidence record contains a raw command, output body, environment, or transcript excerpt.

## Skill activation boundary

Skill activation is deliberately excluded from this slice pending a separate compatibility design. The core may consume skill-routing metadata, but it will not load or inject skill bodies. Any later task-local activation must preserve native Pi invocation restrictions, explicit authorization, quarantine/trust exclusions, and pi-subagents' explicit grant semantics; it must not inflate the Lead prompt or change global settings. Manual invocation is only a temporary fallback, not the accepted final behavior.

## Verification and rollback

- Unit-test policy boundaries, caps, state transitions, malformed/version-mismatched metadata, and evidence acceptance.
- Contract-test rpiv-todo serialization/replay against an isolated session fixture; verify branch isolation and child-session separation.
- Run portable CI (`npm ci`, `npm test`, `npm run typecheck`). Test Pi integration in an isolated profile without changing global configuration or bypassing the safety net. Report blocked checks rather than weakening controls.
- Rollback is removing/omitting the opt-in extension and leaving native Pi, pi-subagents, and rpiv-todo behavior unchanged. No global settings or agent files are modified by this design.
