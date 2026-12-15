import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import {
  changeTrack,
  createTaskState,
  decodeTaskState,
  finishTask,
  reconcileNativeStatus,
  recordEvidence,
  setOutcome,
  setRevisionBinding,
  transitionPhase,
} from "./state.ts";
import type {
  AcceptanceCriterion,
  EvidenceKind,
  EvidenceResult,
  OrquestaTaskState,
  PhaseTransitionReason,
  RevisionBinding,
  TaskIntent,
  TaskKind,
  TrackChangeReasonCode,
  UserAuthorizationRef,
  WorkflowOutcome,
  WorkflowPhase,
  WorkflowTrack,
} from "./types.ts";
import type { SkillMetadata, SkillRecommendation, SkillRouter } from "../skills/types.ts";
import {
  evaluateAuthorization,
  type SkillAuthorizationManifest,
} from "./authorization.ts";

export type NativeTodoStatus = "pending" | "in_progress" | "completed" | "deleted";

export interface NativeTodoTask {
  id: number;
  status: NativeTodoStatus;
  subject?: string;
  description?: string;
  metadata?: unknown;
}

export type NativeTodoCommand =
  | { action: "get"; id: number }
  | { action: "update"; id: number; metadata: Record<string, unknown> };

export interface OrquestaToolContext {
  /** In-memory session key; never persisted by this adapter. */
  sessionKey: string;
  workspaceId: string;
  currentRevision: RevisionBinding;
  /** True only when Pi exposes the native reader in this tool call's callable tool set. */
  nativeReaderAvailable?: boolean;
  /** Provenance only; the host supplies this after separately recognizing explicit user authorization. */
  authorization?: UserAuthorizationRef;
  /** Host-only check for an explicit confirmation of this exact native task and initialization scope. */
  validateAuthorization?: (task: NativeTodoTask, action: Extract<OrquestaToolAction, { action: "initialize" }>) => Promise<boolean>;
  /** Usually delegates to ExtensionToolContext.executeTool("todo", command). */
  executeTodo(command: NativeTodoCommand): Promise<unknown>;
}

export type OrquestaToolAction =
  | { action: "initialize"; taskId: number; track: WorkflowTrack; kind: TaskKind; intent: TaskIntent; criteria: AcceptanceCriterion[] }
  | { action: "discover-skills"; taskId?: number; query: string }
  | { action: "read"; taskId: number }
  | { action: "list-observed" }
  | { action: "change-track"; taskId: number; expectedRevision: number; track: WorkflowTrack; reasonCode: TrackChangeReasonCode }
  | { action: "transition-phase"; taskId: number; expectedRevision: number; phase: WorkflowPhase; reason?: PhaseTransitionReason }
  | { action: "set-outcome"; taskId: number; expectedRevision: number; outcome: Exclude<WorkflowOutcome, "verified" | "finished-unverified"> }
  | { action: "sync-revision"; taskId: number; expectedRevision: number }
  | { action: "record-evidence"; taskId: number; expectedRevision: number; evidenceId: string; criterionId: string; kind: EvidenceKind; result: EvidenceResult; sourceRef: string }
  | { action: "finish"; taskId: number; expectedRevision: number };

export interface PiToolResultEvent {
  toolCallId: string;
  toolName: string;
  isError: boolean;
  input?: Record<string, unknown>;
  parentToolCallId?: string;
}

export interface ObservedEvidenceSource {
  sourceRef: string;
  sourceType: "tool-result" | "user-message";
  workspaceId: string;
  toolName?: string;
  isError?: boolean;
  revision: RevisionBinding;
}

export interface OrquestaAdapterResult {
  state?: OrquestaTaskState;
  nativeStatus?: NativeTodoStatus;
  nativeOutcome?: WorkflowOutcome;
  observed?: ObservedEvidenceSource[];
  skillDiscovery?: {
    decision: "recommend" | "abstain";
    reason: string;
    remainingSkills?: number;
    recommendations: Array<{ id: string; name: string; description: string; path: string; matchedTerms: string[] }>;
  };
}

export interface PiToolResultApi {
  on(event: "tool_result", handler: (event: PiToolResultEvent, context: unknown) => void): () => void;
}

export interface PiInputEvent {
  source: "interactive" | "rpc" | "extension";
  text: string;
}

export interface PiInputApi {
  on(event: "input", handler: (event: PiInputEvent, context: unknown) => void): () => void;
}

export interface OrquestaAdapter {
  observeToolResult(sessionKey: string, event: PiToolResultEvent, revision: RevisionBinding, workspaceId: string): string;
  observeUserMessage(sessionKey: string, eventId: string, revision: RevisionBinding, workspaceId: string): string;
  listObserved(sessionKey: string, workspaceId: string): ObservedEvidenceSource[];
  handle(context: OrquestaToolContext, action: OrquestaToolAction): Promise<OrquestaAdapterResult>;
}

class ObservationRegistry {
  private readonly sessions = new Map<string, Map<string, ObservedEvidenceSource>>();
  private readonly limitPerSession: number;

  constructor(limitPerSession = 256) {
    if (!Number.isSafeInteger(limitPerSession) || limitPerSession < 1) throw new Error("observation limit must be positive");
    this.limitPerSession = limitPerSession;
  }

  add(sessionKey: string, source: ObservedEvidenceSource, rawId: string): string {
    requireSessionKey(sessionKey);
    if (typeof rawId !== "string" || rawId.length === 0 || rawId.length > 1024) throw new Error("observation id is invalid");
    requireWorkspaceId(source.workspaceId);
    const sourceRef = `${source.sourceType === "tool-result" ? "tool" : "user"}-${createHash("sha256")
      .update(JSON.stringify([
        sessionKey,
        source.workspaceId,
        source.sourceType,
        source.revision.code,
        source.revision.environment,
        source.toolName ?? "",
        source.isError ?? false,
        rawId,
      ]))
      .digest("hex")}`;
    let session = this.sessions.get(sessionKey);
    if (!session) {
      session = new Map();
      this.sessions.set(sessionKey, session);
    }
    session.delete(sourceRef);
    session.set(sourceRef, { ...source, sourceRef, revision: { ...source.revision } });
    if (session.size > this.limitPerSession) {
      const oldest = session.keys().next().value;
      if (oldest !== undefined) session.delete(oldest);
    }
    return sourceRef;
  }

  get(sessionKey: string, sourceRef: string): ObservedEvidenceSource | undefined {
    const source = this.sessions.get(sessionKey)?.get(sourceRef);
    return source ? { ...source, revision: { ...source.revision } } : undefined;
  }

  list(sessionKey: string, workspaceId: string): ObservedEvidenceSource[] {
    requireWorkspaceId(workspaceId);
    return [...(this.sessions.get(sessionKey)?.values() ?? [])]
      .filter((source) => source.workspaceId === workspaceId)
      .map((source) => ({ ...source, revision: { ...source.revision } }));
  }
}

class TaskWriteQueue {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(sessionKey: string, taskId: number, operation: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([sessionKey, taskId]);
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    this.tails.set(key, tail);
    try {
      await previous;
      return await operation();
    } finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireSessionKey(value: string): void {
  if (typeof value !== "string" || value.length === 0) throw new Error("sessionKey is required");
}

function requireWorkspaceId(value: string): void {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value)) {
    throw new Error("workspaceId must be an opaque identifier");
  }
}

function assertTaskStateScope(task: NativeTodoTask, state: OrquestaTaskState, workspaceId: string): void {
  if (state.taskId !== task.id) throw new Error("Orquesta taskId does not match the native todo task");
  if (state.workspaceId !== workspaceId) throw new Error("Orquesta state belongs to a different workspace");
}

function readState(task: NativeTodoTask): OrquestaTaskState | undefined {
  if (task.metadata === undefined) return undefined;
  if (!isRecord(task.metadata)) throw new Error("native todo metadata is malformed");
  const state = task.metadata.orquesta;
  return state === undefined ? undefined : decodeTaskState(state);
}

function todoDetails(outcome: unknown, action: string): Record<string, unknown> {
  if (!isRecord(outcome)) throw new Error(`native todo ${action} returned a malformed result`);
  const result = isRecord(outcome.result) ? outcome.result : outcome;
  if (outcome.isError === true || result.isError === true) throw new Error(`native todo ${action} failed`);
  if (!isRecord(result.details)) throw new Error(`native todo ${action} omitted task details`);
  if (typeof result.details.error === "string") throw new Error(`native todo ${action} failed: ${result.details.error}`);
  return result.details;
}

async function getTask(context: OrquestaToolContext, taskId: number): Promise<NativeTodoTask> {
  if (!Number.isSafeInteger(taskId) || taskId < 1) throw new Error("taskId must be a positive integer");
  const details = todoDetails(await context.executeTodo({ action: "get", id: taskId }), "get");
  if (!Array.isArray(details.tasks)) throw new Error("native todo get omitted tasks");
  const task = details.tasks.find((candidate) => isRecord(candidate) && candidate.id === taskId);
  if (!isRecord(task) || !Number.isSafeInteger(task.id)) throw new Error(`native todo task #${taskId} was not found`);
  if (task.status !== "pending" && task.status !== "in_progress" && task.status !== "completed" && task.status !== "deleted") {
    throw new Error(`native todo task #${taskId} has an invalid status`);
  }
  const subject = [task.subject, task.title, task.content, task.text, task.task].find((value) => typeof value === "string");
  return {
    id: task.id as number,
    status: task.status,
    ...(typeof subject === "string" ? { subject } : {}),
    ...(typeof task.description === "string" ? { description: task.description } : {}),
    ...(task.metadata === undefined ? {} : { metadata: task.metadata }),
  };
}

async function writeState(
  context: OrquestaToolContext,
  task: NativeTodoTask,
  previous: OrquestaTaskState | undefined,
  next: OrquestaTaskState,
): Promise<OrquestaTaskState> {
  if (task.status === "deleted") throw new Error("deleted native todo tasks cannot be changed");
  if (next.taskId !== task.id) throw new Error("Orquesta taskId does not match the native todo task");
  if (previous) {
    if (next.workspaceId !== previous.workspaceId) throw new Error("Orquesta workspaceId cannot change");
    if (next.revision <= previous.revision) throw new Error("Orquesta update must advance its revision");
  } else if (next.revision !== 0) {
    throw new Error("initial Orquesta state must start at revision 0");
  }

  const canonicalNext = decodeTaskState(next);
  todoDetails(await context.executeTodo({ action: "update", id: task.id, metadata: { orquesta: canonicalNext } }), "update");
  const readbackTask = await getTask(context, task.id);
  const readback = readState(readbackTask);
  if (!readback || JSON.stringify(readback) !== JSON.stringify(canonicalNext)) {
    throw new Error("Orquesta metadata readback did not match the update");
  }
  return readback;
}

function sameRevision(left: RevisionBinding, right: RevisionBinding): boolean {
  return left.code === right.code && left.environment === right.environment;
}

function approvedScopeKey(context: OrquestaToolContext, taskId: number): string {
  return JSON.stringify([context.sessionKey, context.workspaceId, taskId]);
}

function scopeFingerprint(task: NativeTodoTask, state: OrquestaTaskState): string {
  return JSON.stringify({
    subject: task.subject ?? "",
    description: task.description ?? "",
    taskId: state.taskId,
    workspaceId: state.workspaceId,
    kind: state.kind,
    intent: state.intent,
    criteria: state.criteria,
    authorization: state.authorization,
  });
}

function assertApprovedScope(
  context: OrquestaToolContext,
  task: NativeTodoTask,
  state: OrquestaTaskState,
  approvedScopes: Map<string, string>,
): void {
  if (state.intent !== "authorized-execution") return;
  const approved = approvedScopes.get(approvedScopeKey(context, task.id));
  if (!approved || approved !== scopeFingerprint(task, state)) {
    throw new Error("authorized task scope does not match host-confirmed scope");
  }
}

export interface OrquestaSkillDiscoveryOptions {
  router: Pick<SkillRouter, "recommend" | "resolve">;
  getAuthorizationManifest: () => SkillAuthorizationManifest | undefined;
}

interface DiscoveryLedger {
  calls: number;
  skillIds: Set<string>;
}

const MAX_DISCOVERY_QUERY_CHARS = 512;
const MAX_DISCOVERY_CALLS = 5;
const MAX_DISCOVERY_SKILLS = 5;
const MAX_DISCOVERY_RESULTS = 3;
const MAX_DISCOVERY_LEDGER_ENTRIES = 128;
const MAX_READ_PATHS_PER_WORKSPACE = 256;

function modelInvocableSkill(
  router: OrquestaSkillDiscoveryOptions["router"],
  recommendation: SkillRecommendation,
): SkillMetadata | undefined {
  const candidate = recommendation.skill;
  const discovered = candidate.nativeInvocation === "enabled";
  const hostResolvable = candidate.nativeInvocation === "not-discovered";
  if (
    recommendation.duplicateName ||
    recommendation.invocationRestriction !== candidate.invocationRestriction ||
    candidate.source !== "canonical-library" ||
    candidate.disableModelInvocation ||
    (!discovered && !hostResolvable) ||
    candidate.invocationRestriction !== (discovered ? "none" : "manual-only") ||
    candidate.name.length === 0 || candidate.name.length > 128 ||
    candidate.description.length === 0 || candidate.description.length > 1_024 ||
    candidate.canonicalPath.length === 0 || candidate.canonicalPath.length > 4_096 ||
    !isAbsolute(candidate.canonicalPath)
  ) return undefined;

  const resolution = router.resolve(candidate.id);
  const skill = resolution.skill;
  if (
    resolution.status !== (discovered ? "resolved" : "manual-only") ||
    resolution.invocationRestriction !== candidate.invocationRestriction ||
    !skill || skill.id !== candidate.id || skill.name !== candidate.name ||
    skill.source !== "canonical-library" || skill.disableModelInvocation ||
    skill.nativeInvocation !== candidate.nativeInvocation ||
    skill.invocationRestriction !== candidate.invocationRestriction ||
    resolution.canonicalPath !== candidate.canonicalPath
  ) return undefined;

  try {
    return realpathSync(candidate.canonicalPath) === candidate.canonicalPath ? skill : undefined;
  } catch {
    return undefined;
  }
}

function authorizationContext(state: OrquestaTaskState | undefined, context: OrquestaToolContext) {
  return {
    workspaceId: context.workspaceId,
    revision: context.currentRevision.code,
    ...(state ? { track: state.track, phase: state.phase } : {}),
  };
}

export function createOrquestaAdapter(discovery?: OrquestaSkillDiscoveryOptions): OrquestaAdapter {
  const observations = new ObservationRegistry();
  const writes = new TaskWriteQueue();
  const discoveryLedgers = new Map<string, DiscoveryLedger>();
  const approvedScopes = new Map<string, string>();
  const readPaths = new Map<string, Set<string>>();

  const rememberReadPath = (sessionKey: string, workspaceId: string, path: string): void => {
    try {
      if (!isAbsolute(path) || path.length > 4_096) return;
      const canonicalPath = realpathSync(path);
      const key = JSON.stringify([sessionKey, workspaceId]);
      const paths = readPaths.get(key) ?? new Set<string>();
      paths.delete(canonicalPath);
      paths.add(canonicalPath);
      if (paths.size > MAX_READ_PATHS_PER_WORKSPACE) {
        const oldestPath = paths.values().next().value;
        if (oldestPath !== undefined) paths.delete(oldestPath);
      }
      readPaths.set(key, paths);
      if (readPaths.size > MAX_DISCOVERY_LEDGER_ENTRIES) {
        const oldestWorkspace = readPaths.keys().next().value;
        if (oldestWorkspace !== undefined) readPaths.delete(oldestWorkspace);
      }
    } catch {
      // Unresolvable reader paths cannot identify a discovered skill.
    }
  };

  return {
    observeToolResult(sessionKey, event, revision, workspaceId) {
      if (!event || typeof event.toolCallId !== "string" || typeof event.toolName !== "string" || typeof event.isError !== "boolean") {
        throw new Error("tool result observation is malformed");
      }
      requireSessionKey(sessionKey);
      requireWorkspaceId(workspaceId);
      if (event.toolName === "read" && !event.isError && typeof event.input?.path === "string") {
        rememberReadPath(sessionKey, workspaceId, event.input.path);
      }
      return observations.add(sessionKey, {
        sourceRef: "",
        sourceType: "tool-result",
        toolName: event.toolName,
        isError: event.isError,
        revision,
        workspaceId,
      }, event.toolCallId);
    },

    observeUserMessage(sessionKey, eventId, revision, workspaceId) {
      return observations.add(sessionKey, {
        sourceRef: "",
        sourceType: "user-message",
        revision,
        workspaceId,
      }, eventId);
    },

    listObserved(sessionKey, workspaceId) {
      return observations.list(sessionKey, workspaceId);
    },

    async handle(context, action) {
      requireSessionKey(context.sessionKey);
      if (action.action === "list-observed") return { observed: observations.list(context.sessionKey, context.workspaceId) };

      if (action.action === "discover-skills") {
        requireWorkspaceId(context.workspaceId);
        const query = typeof action.query === "string" ? action.query.trim() : "";
        if (!discovery || query.length === 0 || query.length > MAX_DISCOVERY_QUERY_CHARS || context.nativeReaderAvailable !== true) {
          return { skillDiscovery: { decision: "abstain", reason: "skill discovery is unavailable, the query is invalid, or Pi's native reader is unavailable", recommendations: [] } };
        }
        let state: OrquestaTaskState | undefined;
        if (action.taskId !== undefined) {
          if (!Number.isSafeInteger(action.taskId) || action.taskId < 1) {
            return { skillDiscovery: { decision: "abstain", reason: "taskId is invalid", recommendations: [] } };
          }
          const task = await getTask(context, action.taskId);
          state = readState(task);
          if (state) {
            assertTaskStateScope(task, state, context.workspaceId);
            assertApprovedScope(context, task, state, approvedScopes);
          }
        }

        const ledgerKey = JSON.stringify([context.sessionKey, context.workspaceId, action.taskId ?? null]);
        let ledger = discoveryLedgers.get(ledgerKey);
        if (!ledger) {
          ledger = { calls: 0, skillIds: new Set() };
          discoveryLedgers.set(ledgerKey, ledger);
          if (discoveryLedgers.size > MAX_DISCOVERY_LEDGER_ENTRIES) {
            const oldest = discoveryLedgers.keys().next().value;
            if (oldest !== undefined) discoveryLedgers.delete(oldest);
          }
        }
        if (ledger.calls >= MAX_DISCOVERY_CALLS || ledger.skillIds.size >= MAX_DISCOVERY_SKILLS) {
          return { skillDiscovery: { decision: "abstain", reason: "skill discovery budget is exhausted", recommendations: [] } };
        }
        ledger.calls += 1;

        const result = discovery.router.recommend(query, {
          ...(state ? { stack: [state.track, state.kind, state.intent], phase: state.phase } : {}),
          limit: 5,
        });
        if (result.decision !== "recommend") {
          return { skillDiscovery: { decision: "abstain", reason: result.reason, recommendations: [] } };
        }

        const manifest = discovery.getAuthorizationManifest();
        const readKey = JSON.stringify([context.sessionKey, context.workspaceId]);
        const previouslyRead = readPaths.get(readKey) ?? new Set<string>();
        const remaining = Math.min(MAX_DISCOVERY_RESULTS, MAX_DISCOVERY_SKILLS - ledger.skillIds.size);
        const recommendations: Array<{ id: string; name: string; description: string; path: string; matchedTerms: string[] }> = [];
        for (const candidate of result.candidates) {
          if (recommendations.length >= remaining) break;
          const skill = modelInvocableSkill(discovery.router, candidate);
          if (!skill || ledger.skillIds.has(skill.id) || previouslyRead.has(skill.canonicalPath)) continue;
          const authorization = evaluateAuthorization(
            manifest,
            skill.id,
            skill.name,
            skill.canonicalPath,
            "root-turn",
            skill,
            authorizationContext(state, context),
          );
          if (!authorization.authorized) continue;
          ledger.skillIds.add(skill.id);
          recommendations.push({
            id: skill.id,
            name: skill.name,
            description: skill.description,
            path: skill.canonicalPath,
            matchedTerms: [...candidate.matchedTerms].slice(0, 16),
          });
        }
        return {
          skillDiscovery: {
            decision: recommendations.length > 0 ? "recommend" : "abstain",
            reason: recommendations.length > 0 ? result.reason : "no new relevant skill is authorized for root-turn discovery",
            remainingSkills: Math.max(0, MAX_DISCOVERY_SKILLS - ledger.skillIds.size),
            recommendations,
          },
        };
      }

      const taskId = action.taskId;
      if (!Number.isSafeInteger(taskId) || taskId < 1) throw new Error("taskId must be a positive integer");

      if (action.action === "read") {
        const task = await getTask(context, taskId);
        const state = readState(task);
        if (state) {
          assertTaskStateScope(task, state, context.workspaceId);
          assertApprovedScope(context, task, state, approvedScopes);
        }
        return {
          ...(state ? { state, nativeOutcome: reconcileNativeStatus(state, task.status, context.currentRevision) } : {}),
          nativeStatus: task.status,
        };
      }

      return writes.run(context.sessionKey, taskId, async () => {
        const task = await getTask(context, taskId);
        if (task.status === "deleted") throw new Error("deleted native todo tasks cannot be changed");
        const previous = readState(task);
        if (previous) {
          assertTaskStateScope(task, previous, context.workspaceId);
          assertApprovedScope(context, task, previous, approvedScopes);
        }

        if (action.action === "initialize") {
          if (previous) throw new Error("Orquesta state already exists");
          if (action.intent === "authorized-execution" &&
              (!context.authorization || (context.validateAuthorization !== undefined &&
               !(await context.validateAuthorization(task, action))))) {
            throw new Error("authorized execution requires host confirmation of this exact task scope");
          }
          const initial = createTaskState({
            taskId,
            workspaceId: context.workspaceId,
            track: action.track,
            kind: action.kind,
            intent: action.intent,
            ...(context.authorization ? { authorization: context.authorization } : {}),
            revisionBinding: context.currentRevision,
            criteria: action.criteria,
          });
          const written = await writeState(context, task, undefined, initial);
          if (action.intent === "authorized-execution") {
            approvedScopes.set(approvedScopeKey(context, task.id), scopeFingerprint(task, written));
            if (approvedScopes.size > 256) approvedScopes.delete(approvedScopes.keys().next().value!);
          }
          return { state: written, nativeStatus: task.status };
        }

        if (!previous) throw new Error("Orquesta state is not initialized");
        if (previous.revision !== action.expectedRevision) {
          throw new Error(`stale revision: expected ${action.expectedRevision}, current ${previous.revision}`);
        }

        let next: OrquestaTaskState;
        switch (action.action) {
          case "change-track":
            next = changeTrack(previous, action.expectedRevision, action.track, action.reasonCode);
            break;
          case "transition-phase":
            next = transitionPhase(previous, action.expectedRevision, action.phase, action.reason);
            break;
          case "set-outcome":
            next = setOutcome(previous, action.expectedRevision, action.outcome);
            break;
          case "sync-revision":
            next = setRevisionBinding(previous, action.expectedRevision, context.currentRevision);
            break;
          case "record-evidence": {
            if (!sameRevision(previous.revisionBinding, context.currentRevision)) {
              throw new Error("task revision changed; sync the revision before recording evidence");
            }
            const source = observations.get(context.sessionKey, action.sourceRef);
            if (!source) throw new Error("evidence requires an observed source");
            if (source.workspaceId !== previous.workspaceId) throw new Error("evidence source belongs to a different workspace");
            if (source.sourceType === "tool-result" && (source.toolName === "todo" || source.toolName === "orquesta")) {
              throw new Error("native task-management results are not acceptance evidence");
            }
            if (action.kind === "human-attestation" && source.sourceType !== "user-message") {
              throw new Error("human-attestation evidence requires an observed user message");
            }
            if (action.kind !== "human-attestation" && source.sourceType !== "tool-result") {
              throw new Error("this evidence kind requires an observed tool result");
            }
            if (source.isError === true && action.result === "satisfies") throw new Error("a failed tool result cannot satisfy evidence");
            next = recordEvidence(previous, action.expectedRevision, {
              id: action.evidenceId,
              taskId,
              workspaceId: previous.workspaceId,
              criterionId: action.criterionId,
              kind: action.kind,
              result: action.result,
              revision: source.revision,
              sourceRef: source.sourceRef,
            });
            break;
          }
          case "finish":
            next = finishTask(previous, action.expectedRevision, context.currentRevision);
            break;
          default:
            throw new Error("unsupported Orquesta action");
        }
        if (next.revision === previous.revision) return { state: previous, nativeStatus: task.status };
        return { state: await writeState(context, task, previous, next), nativeStatus: task.status };
      });
    },
  };
}

export interface PiObserverContextResolvers {
  sessionKey(context: unknown): string;
  revision(context: unknown): RevisionBinding;
  workspaceId(context: unknown): string;
}

export function registerPiToolResultObserver(
  pi: PiToolResultApi,
  adapter: OrquestaAdapter,
  contextResolvers: PiObserverContextResolvers,
): () => void {
  return pi.on("tool_result", (event, context) => {
    adapter.observeToolResult(
      contextResolvers.sessionKey(context),
      event,
      contextResolvers.revision(context),
      contextResolvers.workspaceId(context),
    );
  });
}

export function registerPiUserMessageObserver(
  pi: PiInputApi,
  adapter: OrquestaAdapter,
  contextResolvers: PiObserverContextResolvers,
  onObservedUserMessage: (sourceRef: string, context: unknown, event: PiInputEvent) => void,
): () => void {
  return pi.on("input", (event, context) => {
    if (event.source !== "interactive" && event.source !== "rpc") return;
    const eventId = randomUUID();
    const sourceRef = adapter.observeUserMessage(
      contextResolvers.sessionKey(context),
      eventId,
      contextResolvers.revision(context),
      contextResolvers.workspaceId(context),
    );
    onObservedUserMessage(sourceRef, context, event);
  });
}

export function createOrquestaToolDefinition<TSchema extends object>(
  parameters: TSchema,
  adapter: OrquestaAdapter,
  contextForTool: (context: unknown, action: OrquestaToolAction) => OrquestaToolContext | Promise<OrquestaToolContext>,
) {
  return {
    name: "orquesta",
    label: "Orquesta",
    description: "Manage Orquesta workflow metadata on existing native todo tasks, or request a bounded list of authorized skill references for the current task. Skill discovery never returns skill bodies. Evidence results are caller assessments; observed successful calls alone do not prove acceptance criteria. This tool does not create, delete, or change native task status.",
    parameters,
    async execute(
      _toolCallId: string,
      action: OrquestaToolAction,
      _signal?: AbortSignal,
      _onUpdate?: unknown,
      context?: unknown,
    ) {
      if (context === undefined) throw new Error("Orquesta tool context is unavailable");
      const result = await adapter.handle(await contextForTool(context, action), action);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
        details: result,
      };
    },
  };
}

export interface PiToolCallEvent {
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
  parentToolCallId?: string;
}

export interface PiToolCallApi {
  on(event: "tool_call", handler: (event: PiToolCallEvent, context: unknown) => void | Promise<void>): () => void;
}

export interface PiSubagentSkillAgentPolicy {
  /** Only attach skills to agent definitions that do not inherit the parent's skill loadout. */
  inheritSkills: boolean;
  /** Effective context after native defaults and per-call options are applied. */
  effectiveContext: "fresh" | "fork" | "profile";
  /** Host attestation that this agent's configured skill paths resolve the selected canonical skill. */
  canResolveSkill: boolean;
}

interface PlannedSubagentCall {
  input: Record<string, unknown>;
  agentName: string;
  task: string;
  options?: Record<string, unknown>;
}

function hasTaskWorkInput(input: Record<string, unknown>): boolean {
  return input.action === undefined && input.workflow === undefined &&
    typeof input.agent === "string" && typeof input.task === "string";
}

function plannedSubagentCall(event: PiToolCallEvent): PlannedSubagentCall | undefined {
  if (event.toolName !== "subagent" || event.parentToolCallId !== undefined || !hasTaskWorkInput(event.input)) return undefined;
  const task = (event.input.task as string).trim();
  if (task.length === 0 || task.length > 16_384 || Object.hasOwn(event.input, "skill")) return undefined;
  if (event.input.options !== undefined && !isRecord(event.input.options)) return undefined;
  const options = isRecord(event.input.options) ? event.input.options : undefined;
  if (options && !canAddSkillToOptions(options)) return undefined;
  return {
    input: event.input,
    agentName: event.input.agent as string,
    task,
    options,
  };
}

function canAddSkillToOptions(options: Record<string, unknown>): boolean {
  return !Object.hasOwn(options, "skill") && (options.context === undefined || options.context === "fresh");
}

function isModelInvocableCandidate(selected: SkillRecommendation): boolean {
  const skill = selected.skill;
  const discovered = skill.nativeInvocation === "enabled" && skill.invocationRestriction === "none";
  const hostResolvable = skill.nativeInvocation === "not-discovered" && skill.invocationRestriction === "manual-only";
  return !selected.duplicateName && !skill.disableModelInvocation &&
    selected.invocationRestriction === skill.invocationRestriction && (discovered || hostResolvable);
}

function resolvedModelInvocableSkill(
  router: Pick<SkillRouter, "recommend" | "resolve">,
  task: string,
): SkillMetadata | undefined {
  const recommendation = router.recommend(task);
  const selected = recommendation.decision === "recommend" ? recommendation.selected : undefined;
  if (!selected || !isModelInvocableCandidate(selected)) return undefined;

  const resolution = router.resolve(selected.skill.id);
  const skill = resolution.skill;
  const expectedStatus = selected.skill.nativeInvocation === "enabled" ? "resolved" : "manual-only";
  if (
    resolution.status !== expectedStatus ||
    resolution.invocationRestriction !== selected.skill.invocationRestriction ||
    !skill ||
    skill.id !== selected.skill.id ||
    skill.disableModelInvocation ||
    skill.nativeInvocation !== selected.skill.nativeInvocation ||
    skill.invocationRestriction !== selected.skill.invocationRestriction ||
    !resolution.canonicalPath ||
    resolution.canonicalPath !== skill.canonicalPath
  ) return undefined;
  return skill;
}

export function registerPiSubagentSkillOverrideHook(
  pi: PiToolCallApi,
  router: Pick<SkillRouter, "recommend" | "resolve">,
  resolveAgentPolicy: (agentName: string, skill: SkillMetadata, input: Record<string, unknown>, context: unknown) => PiSubagentSkillAgentPolicy | undefined | Promise<PiSubagentSkillAgentPolicy | undefined>,
  getAuthorizationManifest: () => SkillAuthorizationManifest | undefined,
): () => void {
  return pi.on("tool_call", async (event, context) => {
    const planned = plannedSubagentCall(event);
    if (!planned) return;
    try {
      const skill = resolvedModelInvocableSkill(router, planned.task);
      if (!skill) return;
      const manifest = getAuthorizationManifest();
      const authorization = manifest
        ? evaluateAuthorization(
            manifest,
            skill.id,
            skill.name,
            skill.canonicalPath,
            "child-subagent",
            skill,
            { workspaceId: undefined },
          )
        : { authorized: false, reason: "no authorization manifest configured" };
      if (!authorization.authorized) return;
      const agentPolicy = await resolveAgentPolicy(planned.agentName, skill, planned.input, context);
      if (!agentPolicy || agentPolicy.inheritSkills || !agentPolicy.canResolveSkill) return;
      if (agentPolicy.effectiveContext !== "fresh") return;

      const options = planned.options ?? {};
      options.context = "fresh";
      options.skill = [skill.name];
      planned.input.options = options;
    } catch {
      // Routing is an optional augmentation; a router/config failure leaves the original child call intact.
    }
  });
}
