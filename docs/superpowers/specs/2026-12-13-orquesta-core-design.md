# Orquesta Core and Adaptive Workflows — Design

**Status:** Approved core/workflow slice implemented with opt-in child and root-turn skill adapters connected to authorization manifest and catalog reconciliation lifecycle. Root-turn activation is contract-verified against Pi 1.8.0. Remaining F3 gates: child safety-net (rpiv-todo has no atomic compare-and-set) and provider fallback (blocked by CC Safety Net).

## Goal and scope

Add a small deterministic TypeScript core that helps the existing Pi Lead choose bounded engineering workflows and retain honest progress, without replacing Pi, pi-subagents, or rpiv-todo. The core has no model/provider, filesystem, network, or shell dependency and makes no auxiliary model calls.

Included: independent task dimensions; FAST/STANDARD/DEEP policies; implementation/debugging/research/review/other task kinds; advisory/planning/authorized-execution intent; versioned state transitions; bounded evidence; an opt-in Pi adapter; portable unit/contract tests; per-skill authorization manifest (default-deny, exact identity match); catalog reconciliation lifecycle (`reconcile()`, `previousEntries` baseline tracking); production registration (`registerOrquestaPiExtensions`); Pi extension entrypoint (`~/.pi/agent/extensions/orquesta.ts`); reloadable operator-owned manifest (`~/.pi/agent/orquesta-authorization.json`).

Excluded: memory backends, context pruning/compaction, AEL, provider routing/fallback changes, safety-net changes beyond documentation, global settings/agent edits, mandatory plan files, and F4 work.

## Policy and authority

- **Track** (FAST/STANDARD/DEEP), **task kind**, and **intent** are separate fields. Escalating track or returning to an earlier phase never changes intent or grants tools/authority.
- Research and planning intent cannot imply implementation. `authorized-execution` records explicit user authorization already present in the interaction; it is not minted by a track choice or model-generated state transition. The core represents this only as an opaque reference to a host-observed user-message event; that reference is provenance, not a capability, and does not itself grant or verify native tool access. Native tool permissions remain the actual host boundary.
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

The optional adapter observes, but does not rewrite, host `tool_result` events and delegates task persistence/lifecycle to existing tools. It does not duplicate todo/subagent tools. A separately registered, opt-in skill-override hook may augment only a direct, already-issued native `subagent` task call; it never creates or schedules a child. Direct native todo updates can bypass Orquesta transitions, and direct or nested subagent calls can bypass the optional skill observer. These remain available existing host powers, not Orquesta guarantees. Tests must demonstrate the bypass boundary and ensure native `completed` without current evidence is reported as finished-unverified, not verified. Any enforcement beyond Orquesta-managed calls must be separately justified.

The opt-in `orquesta` tool factory manages metadata on existing native todo tasks only; the host supplies its action schema and context resolver. Reads and updates delegate through permission-checked native todo calls. Updates serialize per session/task, validate metadata readback, and fail closed on stale revisions or workspace/task mismatches. The adapter never creates/deletes tasks or changes native status.

The Pi `tool_result` observer is non-intercepting and stores only a bounded, in-memory opaque reference plus tool name, error flag, workspace ID, and observed revision. A Pi `input` observer accepts only interactive/RPC inputs, ignores extension-generated input, and exposes an opaque observed-message reference through a host callback. It never mints an execution-authorization grant; only a separately recognized explicit user grant may populate the host-supplied authorization provenance. Neither observer stores message text or tool output. Evidence recording is explicit; the adapter checks source type and revision but cannot verify semantic relevance, so evidence results remain caller assessments and successful tool calls alone do not prove a criterion was satisfied.

These protections apply only to Orquesta-managed calls. Session-local writes use revision checks and per-session serialization, but rpiv-todo has no atomic compare-and-set; direct native todo updates can race or bypass Orquesta transitions, and direct subagent launches can bypass its plan. The adapter must not claim atomicity or host-wide enforcement.

## Skill activation boundary

The core policy/state modules remain skill- and Pi-independent and never load skill bodies. The opt-in Pi adapter integrates the F2 router with pi-subagents 0.90.0 through Pi's documented mutable `tool_call` event: for a direct native `subagent` call that already has an agent and non-empty task, it may add exactly one name under `options.skill`. It does not launch a child, alter workflow scripts, handle nested calls, override a supplied skill choice, or change tool grants. The host must attest that the selected agent resolves this canonical path, uses `inheritSkills: false`, and has an effective fresh context; otherwise no override is added. The adapter does not edit agent or global settings.

Offline inspection of pi-subagents 0.90.0 confirmed its model-facing `options` schema admits a `skill` override, its implementation resolves names through the selected agent's configured `skillPath`, and its child-prompt builder filters `disable-model-invocation: true` before adding skill metadata. The body is not injected; the child uses its native read tool. The Orquesta hook additionally requires the F2 router to return one unique, trusted, non-excluded, model-invocable skill and re-resolves it before adding the name. This is contract-tested without launching a child. A direct native subagent call can still bypass Orquesta; the hook augments only calls made while it is explicitly registered.

Root-turn task-local activation is implemented as the opt-in `registerPiRootSkillActivationHook` in `src/orquesta/pi-skill-adapter.ts`. It runs only for user `before_agent_start` events, calls the F2 router for each prompt, re-resolves one unique selected skill, and appends bounded metadata to the mutable structured `systemPromptOptions.skills`. It requires `getAuthorizationManifest()` callback; rejects if manifest is undefined or skill not authorized for `root-turn` scope; skill metadata only added on authorization success. Undefined manifest = denied.

The root-turn adapter is intentionally narrower than the child override: it only accepts a unique, trusted, non-excluded `canonical-library` skill. F2 marks `nativeInvocation: "not-discovered"` as `invocationRestriction: "manual-only"` when a skill is absent from Pi's static paths. For this root-only path, the adapter permits that classification only when the frontmatter's explicit `disable-model-invocation` flag is false, the resolver confirms the same canonical path, and the source is the trusted canonical library. `nativeInvocation: "manual-only"` (the explicit disabled flag), duplicate names, exclusions, quarantine, unresolved paths, and untrusted scopes remain hard denials. The host must construct the router with the active policy exclusions; the adapter does not parse or change Pi settings.

Child-subagent activation is implemented as `registerPiSubagentSkillOverrideHook` in `src/orquesta/pi-adapter.ts`. It requires `getAuthorizationManifest()` callback; rejects if manifest is undefined or skill not authorized for `child-subagent` scope before agent policy checks. Default-deny; undefined manifest = denied.

## Dynamic catalog lifecycle

`catalog.reconcile()` compares current snapshot against `previousEntries` baseline and returns `{ newSkills, removedSkills, changedSkills, unauthorizedSkills, staleSkills }`, then establishes current state as new baseline. This drives incremental updates (add, remove, rename, modify, recover from missed watcher events while Pi remains running). The Pi extension invokes `reconcile()` at startup and on every catalog change while Pi is running. Authorization reconciliation (`reconcileManifest()`) detects newly eligible skills not yet authorized — default-deny, no auto-grant.

## Verification and rollback

Unit/contract tests cover orthogonal dimensions, intent invariance under escalation, reversible phases, revision/evidence invalidation, non-test evidence, stale/conflicting updates, native-status reconciliation, concurrency limits, authorization default-deny, scope gating, expiration, manifest upsert/remove/version bump, catalog reconciliation (new/removed/changed/missed watcher recovery), and live catalog integration.

Rollback is omitting the opt-in adapter; native Pi, pi-subagents, and rpiv-todo behavior remains unchanged. No global settings or agent files are modified.
