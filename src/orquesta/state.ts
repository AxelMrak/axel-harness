import {
  EVIDENCE_KINDS,
  TASK_INTENTS,
  TASK_KINDS,
  WORKFLOW_OUTCOMES,
  WORKFLOW_PHASES,
  WORKFLOW_TRACKS,
  type AcceptanceCriterion,
  type AcceptanceReport,
  type CreateTaskStateInput,
  type EvidenceKind,
  type EvidenceRecord,
  type EvidenceResult,
  type LastTransition,
  type OrquestaTaskState,
  type PhaseTransitionReason,
  type RevisionBinding,
  type TrackChangeReasonCode,
  type TaskIntent,
  type UserAuthorizationRef,
  type WorkflowOutcome,
  type WorkflowPhase,
  type WorkflowTrack,
} from "./types.ts";

export const MAX_ACCEPTANCE_CRITERIA = 32;
export const MAX_EVIDENCE_RECORDS = 64;
const OPAQUE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const PHASE_ORDER: Record<WorkflowPhase, number> = { intake: 0, plan: 1, execute: 2, verify: 3, deliver: 4 };
const REASON_CODES = ["new-evidence", "review-finding", "scope-change", "dependency-change", "operator-request"] as const;
const TRACK_REASON_CODES: readonly TrackChangeReasonCode[] = ["new-evidence", "risk-discovered", "scope-change", "operator-request"];

function requireOpaqueId(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !OPAQUE_ID.test(value)) throw new Error(`${label} must be an opaque identifier`);
}

function requireRevisionBinding(value: RevisionBinding): void {
  if (!value || typeof value !== "object") throw new Error("revisionBinding is required");
  requireOpaqueId(value.code, "code revision");
  requireOpaqueId(value.environment, "environment revision");
}

function sameRevision(left: RevisionBinding, right: RevisionBinding): boolean {
  return left.code === right.code && left.environment === right.environment;
}

function requireExpectedRevision(state: OrquestaTaskState, expectedRevision: number): void {
  if (expectedRevision !== state.revision) throw new Error(`stale revision: expected ${expectedRevision}, current ${state.revision}`);
}

function cloneState(state: OrquestaTaskState): OrquestaTaskState {
  return {
    ...state,
    ...(state.authorization ? { authorization: { ...state.authorization } } : {}),
    revisionBinding: { ...state.revisionBinding },
    criteria: state.criteria.map((criterion) => ({ ...criterion, evidenceKinds: [...criterion.evidenceKinds] })),
    evidence: state.evidence.map((record) => ({ ...record, revision: { ...record.revision } })),
    ...(state.lastTransition ? { lastTransition: { ...state.lastTransition, evidenceIds: [...state.lastTransition.evidenceIds] } } : {}),
  };
}

function validateCriteria(criteria: AcceptanceCriterion[]): AcceptanceCriterion[] {
  if (!Array.isArray(criteria) || criteria.length > MAX_ACCEPTANCE_CRITERIA) throw new Error(`criteria must contain at most ${MAX_ACCEPTANCE_CRITERIA} items`);
  const seen = new Set<string>();
  return criteria.map((criterion) => {
    requireOpaqueId(criterion?.id, "criterion id");
    if (seen.has(criterion.id)) throw new Error(`duplicate criterion id: ${criterion.id}`);
    seen.add(criterion.id);
    if (!Array.isArray(criterion.evidenceKinds) || criterion.evidenceKinds.length === 0) throw new Error(`criterion ${criterion.id} needs evidence kinds`);
    const kinds = [...new Set(criterion.evidenceKinds)];
    if (kinds.some((kind) => !(EVIDENCE_KINDS as readonly string[]).includes(kind))) throw new Error(`criterion ${criterion.id} has an invalid evidence kind`);
    return { id: criterion.id, evidenceKinds: kinds };
  });
}

function validateEvidenceRecord(record: EvidenceRecord): void {
  requireOpaqueId(record?.id, "evidence id");
  requireOpaqueId(record?.workspaceId, "workspaceId");
  requireOpaqueId(record?.criterionId, "criterionId");
  requireOpaqueId(record?.sourceRef, "sourceRef");
  if (!Number.isSafeInteger(record.taskId) || record.taskId < 1) throw new Error("evidence taskId must be a positive integer");
  if (!(EVIDENCE_KINDS as readonly string[]).includes(record.kind)) throw new Error("invalid evidence kind");
  if (!("satisfies" === record.result || "does-not-satisfy" === record.result || "informational" === record.result)) throw new Error("invalid evidence result");
  requireRevisionBinding(record.revision);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMember<const T extends readonly string[]>(values: T, value: unknown): value is T[number] {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

function isFinishedOutcome(value: string): value is "verified" | "finished-unverified" {
  return value === "verified" || value === "finished-unverified";
}

function isMutableOutcome(value: string): value is Exclude<WorkflowOutcome, "verified" | "finished-unverified"> {
  return isMember(WORKFLOW_OUTCOMES, value) && !isFinishedOutcome(value);
}

function decodeRevisionBinding(value: unknown): RevisionBinding {
  if (!isRecord(value)) throw new Error("revisionBinding must be an object");
  const revision = { code: value.code as string, environment: value.environment as string };
  requireRevisionBinding(revision);
  return revision;
}

function decodeEvidenceRecord(value: unknown): EvidenceRecord {
  if (!isRecord(value)) throw new Error("evidence record must be an object");
  const record: EvidenceRecord = {
    id: value.id as string,
    taskId: value.taskId as number,
    workspaceId: value.workspaceId as string,
    criterionId: value.criterionId as string,
    kind: value.kind as EvidenceKind,
    result: value.result as EvidenceResult,
    revision: decodeRevisionBinding(value.revision),
    sourceRef: value.sourceRef as string,
  };
  validateEvidenceRecord(record);
  return { ...record, revision: { ...record.revision } };
}

type DecodedTaskIdentity = Pick<OrquestaTaskState, "taskId" | "workspaceId" | "revision" | "track" | "kind" | "intent" | "phase" | "outcome">;

function decodeTaskIdentity(value: Record<string, unknown>): DecodedTaskIdentity {
  if (value.schemaVersion !== 1) throw new Error("unsupported schemaVersion");
  const taskId = value.taskId;
  if (!Number.isSafeInteger(taskId) || (taskId as number) < 1) throw new Error("taskId must be a positive integer");
  const workspaceId = value.workspaceId;
  requireOpaqueId(workspaceId, "workspaceId");
  const revision = value.revision;
  if (!Number.isSafeInteger(revision) || (revision as number) < 0) throw new Error("revision must be a non-negative integer");
  const track = value.track;
  if (!isMember(WORKFLOW_TRACKS, track)) throw new Error("invalid workflow track");
  const kind = value.kind;
  if (!isMember(TASK_KINDS, kind)) throw new Error("invalid task kind");
  const intent = value.intent;
  if (!isMember(TASK_INTENTS, intent)) throw new Error("invalid task intent");
  const phase = value.phase;
  if (!isMember(WORKFLOW_PHASES, phase)) throw new Error("invalid workflow phase");
  const outcome = value.outcome;
  if (!isMember(WORKFLOW_OUTCOMES, outcome)) throw new Error("invalid workflow outcome");
  return { taskId: taskId as number, workspaceId, revision: revision as number, track, kind, intent, phase, outcome };
}

function decodeAuthorization(value: unknown, intent: TaskIntent): UserAuthorizationRef | undefined {
  if (value === undefined) {
    if (intent === "authorized-execution") throw new Error("authorized execution requires a user-message reference");
    return undefined;
  }
  if (!isRecord(value) || value.source !== "user-message") throw new Error("authorization must reference a user message");
  requireOpaqueId(value.eventId, "authorization eventId");
  return { source: "user-message", eventId: value.eventId };
}

function decodeEvidenceSet(value: unknown, identity: DecodedTaskIdentity, criteria: AcceptanceCriterion[]): EvidenceRecord[] {
  if (!Array.isArray(value) || value.length > MAX_EVIDENCE_RECORDS) throw new Error(`evidence must contain at most ${MAX_EVIDENCE_RECORDS} records`);
  const criterionById = new Map(criteria.map((criterion) => [criterion.id, criterion]));
  const ids = new Set<string>();
  return value.map((item) => {
    const record = decodeEvidenceRecord(item);
    if (record.taskId !== identity.taskId || record.workspaceId !== identity.workspaceId) throw new Error("evidence does not match task identity");
    const criterion = criterionById.get(record.criterionId);
    if (!criterion || !criterion.evidenceKinds.includes(record.kind)) throw new Error("evidence does not match an acceptance criterion");
    if (ids.has(record.id)) throw new Error(`duplicate evidence id: ${record.id}`);
    ids.add(record.id);
    return record;
  });
}

function decodeTransitionEvidenceIds(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("lastTransition is malformed");
  const evidenceIds = value.map((id) => {
    requireOpaqueId(id, "transition evidence id");
    return id;
  });
  if (new Set(evidenceIds).size !== evidenceIds.length) throw new Error("lastTransition has duplicate evidence ids");
  return evidenceIds;
}

function decodePhaseTransition(value: Record<string, unknown>, evidenceIds: string[]): LastTransition {
  const from = value.from;
  const to = value.to;
  const reasonCode = value.reasonCode;
  if (!isMember(WORKFLOW_PHASES, from) || !isMember(WORKFLOW_PHASES, to)) throw new Error("lastTransition phase is invalid");
  if (reasonCode !== undefined && !isMember(REASON_CODES, reasonCode)) throw new Error("lastTransition reason is invalid");
  return { axis: "phase", from, to, ...(reasonCode ? { reasonCode } : {}), evidenceIds };
}

function decodeTrackTransition(value: Record<string, unknown>, evidenceIds: string[]): LastTransition {
  const from = value.from;
  const to = value.to;
  const reasonCode = value.reasonCode;
  if (!isMember(WORKFLOW_TRACKS, from) || !isMember(WORKFLOW_TRACKS, to)) throw new Error("lastTransition track is invalid");
  if (!isMember(TRACK_REASON_CODES, reasonCode)) throw new Error("lastTransition reason is invalid");
  if (evidenceIds.length !== 0) throw new Error("track transition cannot reference evidence");
  return { axis: "track", from, to, reasonCode, evidenceIds };
}

function decodeRevisionTransition(value: Record<string, unknown>, evidenceIds: string[]): LastTransition {
  const from = value.from;
  const to = value.to;
  if (!isMember(WORKFLOW_PHASES, from) || !isMember(WORKFLOW_PHASES, to) || value.reasonCode !== "revision-changed") {
    throw new Error("lastTransition revision change is invalid");
  }
  return { axis: "revision", from, to, reasonCode: "revision-changed", evidenceIds };
}

function decodeLastTransition(value: unknown): LastTransition {
  if (!isRecord(value)) throw new Error("lastTransition is malformed");
  const evidenceIds = decodeTransitionEvidenceIds(value.evidenceIds);
  switch (value.axis) {
    case "phase": return decodePhaseTransition(value, evidenceIds);
    case "track": return decodeTrackTransition(value, evidenceIds);
    case "revision": return decodeRevisionTransition(value, evidenceIds);
    default: throw new Error("lastTransition axis is invalid");
  }
}

function validateFinishedState(state: OrquestaTaskState): void {
  if (state.outcome !== "verified" && state.outcome !== "finished-unverified") return;
  const report = evaluateAcceptance(state, state.revisionBinding);
  const acceptanceVerified = state.criteria.length > 0
    && report.missingCriterionIds.length === 0
    && report.conflictingCriterionIds.length === 0;
  if (state.outcome === "verified" && !acceptanceVerified) throw new Error("verified state lacks current acceptance evidence");
  if (state.outcome === "finished-unverified" && acceptanceVerified) throw new Error("finished-unverified state has satisfied acceptance criteria");
  if (state.phase !== "deliver" || state.lastTransition?.axis !== "phase" || state.lastTransition.to !== "deliver") {
    throw new Error("finished state must record delivery");
  }
}

export function decodeTaskState(value: unknown): OrquestaTaskState {
  if (!isRecord(value)) throw new Error("task state must be an object");
  const identity = decodeTaskIdentity(value);
  const authorization = decodeAuthorization(value.authorization, identity.intent);
  const revisionBinding = decodeRevisionBinding(value.revisionBinding);
  const criteria = validateCriteria(value.criteria as AcceptanceCriterion[]);
  const evidence = decodeEvidenceSet(value.evidence, identity, criteria);
  const lastTransition = value.lastTransition === undefined ? undefined : decodeLastTransition(value.lastTransition);
  if (lastTransition?.evidenceIds.some((id) => !evidence.some((record) => record.id === id))) {
    throw new Error("lastTransition references unknown evidence");
  }
  const decoded: OrquestaTaskState = {
    schemaVersion: 1,
    ...identity,
    ...(authorization ? { authorization } : {}),
    revisionBinding,
    criteria,
    evidence,
    ...(lastTransition ? { lastTransition } : {}),
  };
  validateFinishedState(decoded);
  return decoded;
}

export function createTaskState(input: CreateTaskStateInput): OrquestaTaskState {
  if (!Number.isSafeInteger(input.taskId) || input.taskId < 1) throw new Error("taskId must be a positive integer");
  requireOpaqueId(input.workspaceId, "workspaceId");
  if (!(WORKFLOW_TRACKS as readonly string[]).includes(input.track)) throw new Error("invalid workflow track");
  if (!(TASK_KINDS as readonly string[]).includes(input.kind)) throw new Error("invalid task kind");
  if (!(TASK_INTENTS as readonly string[]).includes(input.intent)) throw new Error("invalid task intent");
  if (input.authorization !== undefined) {
    if (input.authorization.source !== "user-message") throw new Error("authorization must reference a user message");
    requireOpaqueId(input.authorization.eventId, "authorization eventId");
  }
  if (input.intent === "authorized-execution" && input.authorization === undefined) {
    throw new Error("authorized execution requires a user-message reference");
  }
  if (input.phase !== undefined && !(WORKFLOW_PHASES as readonly string[]).includes(input.phase)) throw new Error("invalid workflow phase");
  requireRevisionBinding(input.revisionBinding);
  return {
    schemaVersion: 1,
    taskId: input.taskId,
    workspaceId: input.workspaceId,
    revision: 0,
    track: input.track,
    kind: input.kind,
    intent: input.intent,
    ...(input.authorization ? { authorization: { ...input.authorization } } : {}),
    phase: input.phase ?? "intake",
    outcome: "active",
    revisionBinding: { ...input.revisionBinding },
    criteria: validateCriteria(input.criteria),
    evidence: [],
  };
}

export function changeTrack(
  state: OrquestaTaskState,
  expectedRevision: number,
  track: WorkflowTrack,
  reasonCode: TrackChangeReasonCode,
): OrquestaTaskState {
  requireExpectedRevision(state, expectedRevision);
  if (!(WORKFLOW_TRACKS as readonly string[]).includes(track)) throw new Error("invalid workflow track");
  if (!TRACK_REASON_CODES.includes(reasonCode)) throw new Error("invalid track-change reason");
  if (track === state.track) return state;
  return {
    ...cloneState(state),
    track,
    revision: state.revision + 1,
    lastTransition: { axis: "track", from: state.track, to: track, reasonCode, evidenceIds: [] },
  };
}

export function transitionPhase(
  state: OrquestaTaskState,
  expectedRevision: number,
  phase: WorkflowPhase,
  reason?: PhaseTransitionReason,
): OrquestaTaskState {
  requireExpectedRevision(state, expectedRevision);
  if (!(WORKFLOW_PHASES as readonly string[]).includes(phase)) throw new Error("invalid workflow phase");
  if (phase === state.phase) return state;
  const movingBack = PHASE_ORDER[phase] < PHASE_ORDER[state.phase];
  if (movingBack && !reason) throw new Error("a reason is required to return to an earlier phase");
  if (reason && !(REASON_CODES as readonly string[]).includes(reason.code)) throw new Error("invalid phase-transition reason");
  const evidenceIds = [...new Set(reason?.evidenceIds ?? [])];
  for (const evidenceId of evidenceIds) {
    requireOpaqueId(evidenceId, "evidence id");
    if (!state.evidence.some((record) => record.id === evidenceId && sameRevision(record.revision, state.revisionBinding))) {
      throw new Error(`evidence ${evidenceId} is not current evidence`);
    }
  }
  if (movingBack && (reason?.code === "new-evidence" || reason?.code === "review-finding") && evidenceIds.length === 0) {
    throw new Error("current evidence is required for this phase-transition reason");
  }
  return {
    ...cloneState(state),
    phase,
    ...(movingBack && (state.outcome === "verified" || state.outcome === "finished-unverified") ? { outcome: "active" as const } : {}),
    revision: state.revision + 1,
    lastTransition: { axis: "phase", from: state.phase, to: phase, ...(reason ? { reasonCode: reason.code } : {}), evidenceIds },
  };
}

export function setOutcome(state: OrquestaTaskState, expectedRevision: number, outcome: Exclude<WorkflowOutcome, "verified" | "finished-unverified">): OrquestaTaskState {
  requireExpectedRevision(state, expectedRevision);
  const requestedOutcome: string = outcome;
  if (isFinishedOutcome(requestedOutcome)) throw new Error("finished outcomes must be assigned through finishTask");
  if (!isMutableOutcome(requestedOutcome)) throw new Error("invalid workflow outcome");
  if (isFinishedOutcome(state.outcome)) throw new Error("finished work must be reopened through a phase or revision change");
  if (requestedOutcome === state.outcome) return state;
  return { ...cloneState(state), outcome: requestedOutcome, revision: state.revision + 1 };
}

export function recordEvidence(state: OrquestaTaskState, expectedRevision: number, record: EvidenceRecord): OrquestaTaskState {
  requireExpectedRevision(state, expectedRevision);
  validateEvidenceRecord(record);
  if (record.taskId !== state.taskId) throw new Error("evidence taskId does not match the task");
  if (record.workspaceId !== state.workspaceId) throw new Error("evidence workspaceId does not match the task");
  const criterion = state.criteria.find((candidate) => candidate.id === record.criterionId);
  if (!criterion) throw new Error(`unknown acceptance criterion: ${record.criterionId}`);
  if (!criterion.evidenceKinds.includes(record.kind)) throw new Error("evidence kind is not allowed for this criterion");
  if (!sameRevision(record.revision, state.revisionBinding)) throw new Error("evidence revision does not match the current task revision");
  if (state.evidence.some((existing) => existing.id === record.id)) throw new Error(`duplicate evidence id: ${record.id}`);
  if (state.evidence.length >= MAX_EVIDENCE_RECORDS) throw new Error(`evidence limit reached (${MAX_EVIDENCE_RECORDS})`);
  const reopensFinishedWork = isFinishedOutcome(state.outcome);
  return {
    ...cloneState(state),
    ...(reopensFinishedWork ? {
      phase: "verify" as const,
      outcome: "active" as const,
      lastTransition: { axis: "phase" as const, from: state.phase, to: "verify" as const, reasonCode: "new-evidence" as const, evidenceIds: [record.id] },
    } : {}),
    revision: state.revision + 1,
    evidence: [...state.evidence.map((existing) => ({ ...existing, revision: { ...existing.revision } })), { ...record, revision: { ...record.revision } }],
  };
}

export function evaluateAcceptance(state: OrquestaTaskState, currentRevision: RevisionBinding): AcceptanceReport {
  requireRevisionBinding(currentRevision);
  const staleEvidenceIds: string[] = [];
  const satisfiedCriterionIds: string[] = [];
  const conflictingCriterionIds: string[] = [];
  const missingCriterionIds: string[] = [];

  for (const record of state.evidence) {
    if (record.taskId !== state.taskId || record.workspaceId !== state.workspaceId || !sameRevision(record.revision, currentRevision)) {
      staleEvidenceIds.push(record.id);
    }
  }

  for (const criterion of state.criteria) {
    const relevant = state.evidence.filter((record) =>
      record.taskId === state.taskId
      && record.workspaceId === state.workspaceId
      && record.criterionId === criterion.id
      && criterion.evidenceKinds.includes(record.kind)
      && sameRevision(record.revision, currentRevision),
    );
    const hasSatisfying = relevant.some((record) => record.result === "satisfies");
    const hasFailing = relevant.some((record) => record.result === "does-not-satisfy");
    if (hasSatisfying && hasFailing) conflictingCriterionIds.push(criterion.id);
    if (hasSatisfying && !hasFailing) satisfiedCriterionIds.push(criterion.id);
    else missingCriterionIds.push(criterion.id);
  }

  return { satisfiedCriterionIds, missingCriterionIds, staleEvidenceIds, conflictingCriterionIds };
}

export function finishTask(state: OrquestaTaskState, expectedRevision: number, currentRevision: RevisionBinding): OrquestaTaskState {
  requireExpectedRevision(state, expectedRevision);
  requireRevisionBinding(currentRevision);
  const currentState = sameRevision(state.revisionBinding, currentRevision)
    ? state
    : setRevisionBinding(state, expectedRevision, currentRevision);
  if (currentState.outcome === "blocked") throw new Error("blocked work cannot be marked finished");
  const report = evaluateAcceptance(currentState, currentRevision);
  const verified = currentState.criteria.length > 0
    && report.missingCriterionIds.length === 0
    && report.conflictingCriterionIds.length === 0;
  const satisfyingEvidenceIds = [...new Set(currentState.evidence
    .filter((record) => report.satisfiedCriterionIds.includes(record.criterionId)
      && record.result === "satisfies"
      && sameRevision(record.revision, currentRevision))
    .map((record) => record.id))];
  return {
    ...cloneState(currentState),
    phase: "deliver",
    outcome: verified ? "verified" : "finished-unverified",
    revision: currentState.revision + 1,
    lastTransition: { axis: "phase", from: currentState.phase, to: "deliver", evidenceIds: satisfyingEvidenceIds },
  };
}

export function setRevisionBinding(state: OrquestaTaskState, expectedRevision: number, revisionBinding: RevisionBinding): OrquestaTaskState {
  requireExpectedRevision(state, expectedRevision);
  requireRevisionBinding(revisionBinding);
  if (sameRevision(state.revisionBinding, revisionBinding)) return state;
  const reopen = state.outcome === "verified" || state.outcome === "finished-unverified";
  const phase = reopen ? "execute" : state.phase;
  const staleEvidenceIds = state.evidence.filter((record) => !sameRevision(record.revision, revisionBinding)).map((record) => record.id);
  return {
    ...cloneState(state),
    revision: state.revision + 1,
    revisionBinding: { ...revisionBinding },
    ...(reopen ? { phase, outcome: "active" as const } : {}),
    lastTransition: { axis: "revision", from: state.phase, to: phase, reasonCode: "revision-changed", evidenceIds: staleEvidenceIds },
  };
}

/** Advisory reconciliation for native status changes; it does not intercept native mutations. */
export function reconcileNativeStatus(
  state: OrquestaTaskState,
  nativeStatus: "pending" | "in_progress" | "completed" | "deleted",
  currentRevision: RevisionBinding,
): WorkflowOutcome {
  if (nativeStatus === "deleted") return "blocked";
  if (nativeStatus === "completed") {
    const report = evaluateAcceptance(state, currentRevision);
    return state.criteria.length > 0 && report.missingCriterionIds.length === 0 && report.conflictingCriterionIds.length === 0
      ? "verified"
      : "finished-unverified";
  }
  if (nativeStatus === "in_progress") {
    return state.outcome === "verified" || state.outcome === "finished-unverified" ? "active" : state.outcome;
  }
  return state.outcome === "paused" || state.outcome === "blocked" ? state.outcome : "active";
}
