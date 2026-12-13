import assert from "node:assert/strict";
import test from "node:test";
import * as policy from "../src/orquesta/policy.ts";
import * as state from "../src/orquesta/state.ts";
import type { AcceptanceCriterion, CreateTaskStateInput, EvidenceRecord, RevisionBinding } from "../src/orquesta/types.ts";

const core = { ...policy, ...state };
const api = () => core;

const revision: RevisionBinding = { code: "code-a", environment: "env-a" };
const criterion: AcceptanceCriterion = { id: "acceptance", evidenceKinds: ["executable-check", "review-finding"] };
const evidence = (overrides: Partial<EvidenceRecord> = {}): EvidenceRecord => ({
  id: "ev-1",
  taskId: 7,
  workspaceId: "ws-1",
  criterionId: "acceptance",
  kind: "executable-check",
  result: "satisfies",
  revision,
  sourceRef: "call-1",
  ...overrides,
});

function makeState(overrides: Partial<CreateTaskStateInput> = {}) {
  return api().createTaskState({
    taskId: 7,
    workspaceId: "ws-1",
    track: "STANDARD",
    kind: "implementation",
    intent: "authorized-execution",
    authorization: { source: "user-message", eventId: "user-event-1" },
    revisionBinding: revision,
    criteria: [criterion],
    ...overrides,
  });
}

test("workflow track, task kind, and user-authorized intent remain independent", () => {
  const { workflowPolicy } = api();
  const advisory = workflowPolicy({ track: "DEEP", kind: "research", intent: "advisory" });
  const planning = workflowPolicy({ track: "DEEP", kind: "implementation", intent: "planning" });
  const execution = workflowPolicy({
    track: "FAST",
    kind: "implementation",
    intent: "authorized-execution",
    authorization: { source: "user-message", eventId: "user-event-1" },
  });
  const unreferencedExecution = workflowPolicy({ track: "DEEP", kind: "implementation", intent: "authorized-execution" });

  assert.equal(advisory.executionIntentHasUserReference, false);
  assert.equal(planning.executionIntentHasUserReference, false);
  assert.equal(execution.executionIntentHasUserReference, true);
  assert.equal(unreferencedExecution.executionIntentHasUserReference, false);
  assert.equal(workflowPolicy({
    track: "DEEP",
    kind: "implementation",
    intent: "authorized-execution",
    authorization: { source: "model" as never, eventId: "invented" },
  }).executionIntentHasUserReference, false);
  assert.equal(advisory.kind, "research");
  assert.equal(planning.kind, "implementation");
  assert.equal(execution.track, "FAST");
});

test("workflow tracks provide bounded recommendations without increasing authority", () => {
  const { workflowPolicy, MAX_CONCURRENT_CHILDREN } = api();
  const fast = workflowPolicy({ track: "FAST", kind: "debugging", intent: "planning" });
  const fastExecution = workflowPolicy({
    track: "FAST",
    kind: "implementation",
    intent: "authorized-execution",
    authorization: { source: "user-message", eventId: "user-event-1" },
  });
  const standard = workflowPolicy({ track: "STANDARD", kind: "research", intent: "planning" });
  const deep = workflowPolicy({ track: "DEEP", kind: "implementation", intent: "planning" });

  assert.equal(fast.planInTodoByDefault, true);
  assert.equal(fastExecution.planInTodoByDefault, false);
  assert.equal(fastExecution.executionIntentHasUserReference, true);
  assert.equal(fast.recommendedConcurrency, 0);
  assert.equal(standard.planInTodoByDefault, true);
  assert.equal(standard.recommendedConcurrency, 1);
  assert.equal(deep.planInTodoByDefault, true);
  assert.equal(deep.recommendedConcurrency, 3);
  assert.equal(deep.executionIntentHasUserReference, false);
  assert.equal(MAX_CONCURRENT_CHILDREN, 3);
});

test("task-kind policy supports research and review evidence without requiring executable checks", () => {
  const { workflowPolicy } = api();
  assert.deepEqual(
    workflowPolicy({ track: "STANDARD", kind: "research", intent: "advisory" }).suggestedEvidenceKinds,
    ["research-source"],
  );
  assert.deepEqual(
    workflowPolicy({ track: "STANDARD", kind: "review", intent: "advisory" }).suggestedEvidenceKinds,
    ["review-finding"],
  );
});

test("research evidence can satisfy a criterion without an executable check", () => {
  const { recordEvidence, finishTask } = api();
  const research = makeState({
    kind: "research",
    intent: "advisory",
    authorization: undefined,
    criteria: [{ id: "source", evidenceKinds: ["research-source"] }],
  });
  const withSource = recordEvidence(research, 0, evidence({
    id: "source-evidence",
    criterionId: "source",
    kind: "research-source",
  }));

  assert.equal(finishTask(withSource, 1, revision).outcome, "verified");
});

test("child concurrency validation enforces the shared cap, independent of track", () => {
  const { validateConcurrency } = api();
  assert.equal(validateConcurrency(1, 2).allowed, true);
  assert.equal(validateConcurrency(2, 2).allowed, false);
  assert.equal(validateConcurrency(-1, 1).allowed, false);
});

test("task state creation validates identity and starts at the initial revision", () => {
  const { createTaskState } = api();
  const state = makeState();
  assert.equal(state.schemaVersion, 1);
  assert.equal(state.revision, 0);
  assert.equal(state.phase, "intake");
  assert.equal(state.outcome, "active");
  assert.throws(() => createTaskState({ ...state, taskId: 0 }), /taskId/);
  assert.throws(() => createTaskState({ ...state, workspaceId: "/private/path" }), /workspaceId/);
  assert.throws(() => createTaskState({ ...state, intent: "authorized-execution", authorization: undefined }), /user-message reference/);
  assert.doesNotThrow(() => createTaskState({ ...state, intent: "advisory", authorization: undefined }));
});

test("task state decoder validates schema and rejects malformed metadata", () => {
  const decodeTaskState = (api() as typeof core & { decodeTaskState?: (value: unknown) => unknown }).decodeTaskState;
  assert.ok(decodeTaskState, "task state decoder is missing");
  if (!decodeTaskState) return;

  const state = makeState();
  assert.deepEqual(decodeTaskState(state), state);
  const unverified = api().finishTask(state, 0, revision);
  assert.deepEqual(decodeTaskState(unverified), unverified);
  assert.throws(() => decodeTaskState({ ...state, schemaVersion: 2 }), /schemaVersion/);
  assert.throws(() => decodeTaskState({ ...state, revision: -1 }), /revision/);
  assert.throws(() => decodeTaskState({ ...state, phase: "deliver", outcome: "verified" }), /verified state/);
  assert.throws(
    () => decodeTaskState({ ...state, authorization: { source: "model", eventId: "invented" } }),
    /authorization/,
  );

  const withEvidence = api().recordEvidence(state, 0, evidence());
  const verified = api().finishTask(withEvidence, 1, revision);
  assert.deepEqual(decodeTaskState(verified), verified);
  assert.throws(
    () => decodeTaskState({ ...withEvidence, evidence: [...withEvidence.evidence, withEvidence.evidence[0]] }),
    /duplicate evidence id/,
  );
});

test("track escalation preserves user intent and rejects stale revisions", () => {
  const { changeTrack } = api();
  const state = makeState({ intent: "planning", track: "FAST" });
  const deep = changeTrack(state, 0, "DEEP", "risk-discovered");

  assert.equal(deep.track, "DEEP");
  assert.equal(deep.intent, "planning");
  assert.equal(deep.revision, 1);
  assert.throws(() => changeTrack(state, 1, "STANDARD", "scope-change"), /stale revision/);
});

test("returning to an earlier phase requires a reason and current supporting evidence", () => {
  const { recordEvidence, transitionPhase } = api();
  const withEvidence = recordEvidence(makeState(), 0, evidence());
  const atVerify = transitionPhase(withEvidence, 1, "verify");
  const reopened = transitionPhase(atVerify, 2, "execute", {
    code: "new-evidence",
    evidenceIds: ["ev-1"],
  });

  assert.equal(reopened.phase, "execute");
  assert.equal(reopened.outcome, "active");
  assert.equal(reopened.lastTransition?.reasonCode, "new-evidence");
  assert.throws(() => transitionPhase(atVerify, 2, "plan"), /reason/);
  assert.throws(
    () => transitionPhase(atVerify, 2, "plan", { code: "new-evidence", evidenceIds: ["missing"] }),
    /current evidence/,
  );
});

test("evidence is task-, workspace-, criterion-, kind-, and revision-bound", () => {
  const { recordEvidence } = api();
  const state = makeState();
  assert.throws(() => recordEvidence(state, 0, evidence({ taskId: 8 })), /taskId/);
  assert.throws(() => recordEvidence(state, 0, evidence({ workspaceId: "ws-2" })), /workspaceId/);
  assert.throws(() => recordEvidence(state, 0, evidence({ criterionId: "unknown" })), /criterion/);
  assert.throws(() => recordEvidence(state, 0, evidence({ kind: "research-source" })), /evidence kind/);
  assert.throws(
    () => recordEvidence(state, 0, evidence({ revision: { code: "code-old", environment: "env-a" } })),
    /revision/,
  );
  assert.throws(() => recordEvidence(state, 0, evidence({ sourceRef: "invalid/source/ref" })), /sourceRef/);
});

test("completion requires criterion-matched evidence at the current revision", () => {
  const { recordEvidence, finishTask, evaluateAcceptance } = api();
  const state = makeState();
  const report = evaluateAcceptance(state, revision);
  assert.deepEqual(report.missingCriterionIds, ["acceptance"]);
  assert.throws(() => api().setOutcome(state, 0, "verified" as never), /finishTask/);
  assert.equal(finishTask(state, 0, revision).outcome, "finished-unverified");

  const verified = finishTask(recordEvidence(state, 0, evidence()), 1, revision);
  assert.equal(verified.outcome, "verified");
  assert.equal(verified.phase, "deliver");
  assert.deepEqual(verified.lastTransition?.evidenceIds, ["ev-1"]);
});

test("new evidence reopens finished work for verification", () => {
  const { recordEvidence, finishTask } = api();
  const unverified = finishTask(makeState(), 0, revision);
  const reopened = recordEvidence(unverified, 1, evidence());

  assert.equal(reopened.outcome, "active");
  assert.equal(reopened.phase, "verify");
  assert.deepEqual(reopened.lastTransition?.evidenceIds, ["ev-1"]);
  assert.equal(finishTask(reopened, 2, revision).outcome, "verified");
});

test("conflicting current evidence cannot satisfy acceptance", () => {
  const { recordEvidence, evaluateAcceptance, finishTask } = api();
  const positive = recordEvidence(makeState(), 0, evidence({ id: "ev-pass" }));
  const conflicting = recordEvidence(positive, 1, evidence({ id: "ev-fail", result: "does-not-satisfy" }));
  const report = evaluateAcceptance(conflicting, revision);

  assert.deepEqual(report.conflictingCriterionIds, ["acceptance"]);
  assert.deepEqual(report.missingCriterionIds, ["acceptance"]);
  assert.equal(finishTask(conflicting, 2, revision).outcome, "finished-unverified");
});

test("a relevant revision change invalidates evidence and reopens verified work", () => {
  const { recordEvidence, finishTask, setRevisionBinding, evaluateAcceptance } = api();
  const state = finishTask(recordEvidence(makeState(), 0, evidence()), 1, revision);
  const changed = setRevisionBinding(state, 2, { code: "code-b", environment: "env-a" });

  assert.equal(changed.outcome, "active");
  assert.equal(changed.phase, "execute");
  assert.deepEqual(evaluateAcceptance(changed, { code: "code-b", environment: "env-a" }).missingCriterionIds, ["acceptance"]);
  assert.deepEqual(evaluateAcceptance(state, { code: "code-b", environment: "env-a" }).staleEvidenceIds, ["ev-1"]);
});

test("finishing against a newer revision invalidates prior evidence", () => {
  const { recordEvidence, finishTask, decodeTaskState } = api();
  const state = recordEvidence(makeState(), 0, evidence());
  const finished = finishTask(state, 1, { code: "code-b", environment: "env-a" });

  assert.equal(finished.outcome, "finished-unverified");
  assert.deepEqual(finished.revisionBinding, { code: "code-b", environment: "env-a" });
  assert.deepEqual(finished.lastTransition?.evidenceIds, []);
  assert.deepEqual(decodeTaskState(finished), finished);
});

test("native todo completion without current acceptance evidence remains unverified", () => {
  const { reconcileNativeStatus } = api();
  const state = makeState();
  assert.equal(reconcileNativeStatus(state, "completed", revision), "finished-unverified");
  const verified = api().recordEvidence(state, 0, evidence());
  assert.equal(reconcileNativeStatus(verified, "completed", revision), "verified");
  assert.equal(reconcileNativeStatus(state, "in_progress", revision), "active");
});
