export const WORKFLOW_TRACKS = ["FAST", "STANDARD", "DEEP"] as const;
export type WorkflowTrack = (typeof WORKFLOW_TRACKS)[number];

export const TASK_KINDS = ["implementation", "debugging", "research", "review", "other"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export const TASK_INTENTS = ["advisory", "planning", "authorized-execution"] as const;
export type TaskIntent = (typeof TASK_INTENTS)[number];

/** Adapter provenance only; native Pi tool permissions remain authoritative. */
export interface UserAuthorizationRef {
  source: "user-message";
  eventId: string;
}

export const WORKFLOW_PHASES = ["intake", "plan", "execute", "verify", "deliver"] as const;
export type WorkflowPhase = (typeof WORKFLOW_PHASES)[number];

export const WORKFLOW_OUTCOMES = ["active", "paused", "blocked", "partial", "verified", "finished-unverified"] as const;
export type WorkflowOutcome = (typeof WORKFLOW_OUTCOMES)[number];

export const EVIDENCE_KINDS = ["executable-check", "research-source", "review-finding", "human-attestation"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export type EvidenceResult = "satisfies" | "does-not-satisfy" | "informational";

export interface RevisionBinding {
  code: string;
  environment: string;
}

export interface AcceptanceCriterion {
  id: string;
  evidenceKinds: EvidenceKind[];
}

export interface EvidenceRecord {
  id: string;
  taskId: number;
  workspaceId: string;
  criterionId: string;
  kind: EvidenceKind;
  result: EvidenceResult;
  revision: RevisionBinding;
  sourceRef: string;
}

export type TransitionReasonCode = "new-evidence" | "review-finding" | "scope-change" | "dependency-change" | "operator-request";
export type TrackChangeReasonCode = "new-evidence" | "risk-discovered" | "scope-change" | "operator-request";

export type LastTransition =
  | { axis: "phase"; from: WorkflowPhase; to: WorkflowPhase; reasonCode?: TransitionReasonCode; evidenceIds: string[] }
  | { axis: "track"; from: WorkflowTrack; to: WorkflowTrack; reasonCode: TrackChangeReasonCode; evidenceIds: string[] }
  | { axis: "revision"; from: WorkflowPhase; to: WorkflowPhase; reasonCode: "revision-changed"; evidenceIds: string[] };

export interface OrquestaTaskState {
  schemaVersion: 1;
  taskId: number;
  workspaceId: string;
  revision: number;
  track: WorkflowTrack;
  kind: TaskKind;
  intent: TaskIntent;
  authorization?: UserAuthorizationRef;
  phase: WorkflowPhase;
  outcome: WorkflowOutcome;
  revisionBinding: RevisionBinding;
  criteria: AcceptanceCriterion[];
  evidence: EvidenceRecord[];
  lastTransition?: LastTransition;
}

export interface CreateTaskStateInput {
  taskId: number;
  workspaceId: string;
  track: WorkflowTrack;
  kind: TaskKind;
  intent: TaskIntent;
  authorization?: UserAuthorizationRef;
  phase?: WorkflowPhase;
  revisionBinding: RevisionBinding;
  criteria: AcceptanceCriterion[];
}

export interface PhaseTransitionReason {
  code: TransitionReasonCode;
  evidenceIds?: string[];
}

export interface AcceptanceReport {
  satisfiedCriterionIds: string[];
  missingCriterionIds: string[];
  staleEvidenceIds: string[];
  conflictingCriterionIds: string[];
}
