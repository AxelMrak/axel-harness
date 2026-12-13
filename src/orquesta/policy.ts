import type { EvidenceKind, TaskIntent, TaskKind, UserAuthorizationRef, WorkflowTrack } from "./types.ts";

export const MAX_CONCURRENT_CHILDREN = 3;

export interface WorkflowPolicyInput {
  track: WorkflowTrack;
  kind: TaskKind;
  intent: TaskIntent;
  authorization?: UserAuthorizationRef;
}

export interface WorkflowPolicy {
  track: WorkflowTrack;
  kind: TaskKind;
  intent: TaskIntent;
  /** Indicates a referenced user intent; this is not host tool authorization. */
  executionIntentHasUserReference: boolean;
  planInTodoByDefault: boolean;
  recommendedConcurrency: number;
  maxConcurrentChildren: typeof MAX_CONCURRENT_CHILDREN;
  suggestedEvidenceKinds: EvidenceKind[];
}

const EVIDENCE_BY_KIND = {
  implementation: ["executable-check"],
  debugging: ["executable-check"],
  research: ["research-source"],
  review: ["review-finding"],
  other: ["human-attestation"],
} as const satisfies Record<TaskKind, readonly EvidenceKind[]>;

const OPAQUE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function hasUserAuthorizationReference(value: UserAuthorizationRef | undefined): boolean {
  return value?.source === "user-message"
    && typeof value.eventId === "string"
    && OPAQUE_ID.test(value.eventId);
}

function recommendedConcurrency(track: WorkflowTrack): number {
  switch (track) {
    case "FAST": return 0;
    case "STANDARD": return 1;
    case "DEEP": return MAX_CONCURRENT_CHILDREN;
    default: throw new Error("invalid workflow track");
  }
}

export function workflowPolicy(input: WorkflowPolicyInput): WorkflowPolicy {
  return {
    track: input.track,
    kind: input.kind,
    intent: input.intent,
    executionIntentHasUserReference: input.intent === "authorized-execution" && hasUserAuthorizationReference(input.authorization),
    planInTodoByDefault: input.intent === "planning" || (input.intent === "authorized-execution" && input.track !== "FAST"),
    recommendedConcurrency: recommendedConcurrency(input.track),
    maxConcurrentChildren: MAX_CONCURRENT_CHILDREN,
    suggestedEvidenceKinds: [...EVIDENCE_BY_KIND[input.kind]],
  };
}

export function validateConcurrency(activeChildren: number, requestedChildren: number): { allowed: boolean; total: number; limit: number } {
  const validCounts = Number.isSafeInteger(activeChildren) && activeChildren >= 0
    && Number.isSafeInteger(requestedChildren) && requestedChildren >= 0;
  const total = validCounts ? activeChildren + requestedChildren : Number.POSITIVE_INFINITY;
  return { allowed: validCounts && total <= MAX_CONCURRENT_CHILDREN, total, limit: MAX_CONCURRENT_CHILDREN };
}
