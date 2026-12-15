import { realpathSync } from "node:fs";
import type { NativeTodoTask, OrquestaToolAction } from "./pi-adapter.ts";
import type { UserAuthorizationRef } from "./types.ts";

interface HostContext {
  cwd?: unknown;
  hasUI?: unknown;
  sessionManager?: { getSessionId?: () => unknown };
  ui?: { confirm?: (title: string, message: string) => Promise<unknown> };
  executeTool?: (name: string, input: unknown) => Promise<unknown>;
}

interface HostIdentity { sessionId: string; workspace: string }
interface ObservedRequest extends HostIdentity { text: string }
interface ApprovedRequest extends HostIdentity {
  taskId: number;
  subject: string;
  description: string;
  kind: string;
  track: string;
  intent: string;
  criteria: string;
}

function hostIdentity(context: unknown): HostIdentity | undefined {
  if (!context || typeof context !== "object") return undefined;
  const host = context as HostContext;
  if (typeof host.cwd !== "string" || typeof host.sessionManager?.getSessionId !== "function") return undefined;
  try {
    const sessionId = host.sessionManager.getSessionId();
    if (typeof sessionId !== "string" || sessionId.length === 0) return undefined;
    return { sessionId, workspace: realpathSync(host.cwd) };
  } catch {
    return undefined;
  }
}

function taskFromOutcome(outcome: unknown, taskId: number): Record<string, unknown> | undefined {
  if (!outcome || typeof outcome !== "object") return undefined;
  const outer = outcome as Record<string, unknown>;
  const result = outer.result && typeof outer.result === "object" ? outer.result as Record<string, unknown> : outer;
  const details = result.details;
  if (outer.isError === true || result.isError === true || !details || typeof details !== "object" ||
      typeof (details as Record<string, unknown>).error === "string" ||
      !Array.isArray((details as Record<string, unknown>).tasks)) return undefined;
  const task = ((details as Record<string, unknown>).tasks as unknown[]).find((candidate) =>
    candidate !== null && typeof candidate === "object" && (candidate as Record<string, unknown>).id === taskId);
  return task && typeof task === "object" ? task as Record<string, unknown> : undefined;
}

async function nativeTask(host: HostContext, taskId: number): Promise<Record<string, unknown> | undefined> {
  if (typeof host.executeTool !== "function") return undefined;
  try {
    const task = taskFromOutcome(await host.executeTool("todo", { action: "get", id: taskId }), taskId);
    return task && task.status !== "deleted" ? task : undefined;
  } catch {
    return undefined;
  }
}

function taskText(task: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) if (typeof task[key] === "string") return task[key] as string;
  return "(untitled task)";
}

function criteriaText(action: Extract<OrquestaToolAction, { action: "initialize" }>): string {
  return JSON.stringify(action.criteria);
}

function sameApproval(approved: ApprovedRequest, identity: HostIdentity, task: NativeTodoTask,
  action: Extract<OrquestaToolAction, { action: "initialize" }>, authorization: UserAuthorizationRef | undefined): boolean {
  return !!authorization && approved.sessionId === identity.sessionId && approved.workspace === identity.workspace &&
    approved.taskId === task.id && approved.subject === (task.subject ?? "") &&
    approved.description === (task.description ?? "") && approved.kind === action.kind &&
    approved.track === action.track && approved.intent === action.intent && approved.criteria === criteriaText(action);
}

export function createHostConfirmation() {
  const observed = new Map<string, ObservedRequest>();
  const approved = new Map<string, ApprovedRequest>();
  let inputGeneration = 0;

  return {
    observe(sourceRef: string, ctx: unknown, event: unknown): void {
      // Every new host input, including RPC/extension/invalid input, invalidates stale approval candidates.
      inputGeneration += 1;
      observed.clear();
      approved.clear(); // Pending initialization grants only; established scopes live in the adapter.
      const identity = hostIdentity(ctx);
      if (typeof sourceRef !== "string" || sourceRef.length === 0 || !identity || !event || typeof event !== "object") return;
      const input = event as { source?: unknown; text?: unknown };
      if (input.source === "interactive" && typeof input.text === "string" && input.text.length > 0 && input.text.length <= 8_192) {
        observed.set(sourceRef, { ...identity, text: input.text });
      }
    },

    async authorize(ctx: unknown, action: Extract<OrquestaToolAction, { action: "initialize" }>): Promise<UserAuthorizationRef | undefined> {
      if (!action || action.action !== "initialize" || action.intent !== "authorized-execution" ||
          !Number.isSafeInteger(action.taskId) || action.taskId < 1 || !Array.isArray(action.criteria)) return undefined;
      const identity = hostIdentity(ctx);
      const host = ctx as HostContext | undefined;
      if (!identity || host?.hasUI !== true || typeof host.ui?.confirm !== "function") return undefined;
      const request = [...observed.entries()].reverse().find(([, value]) =>
        value.sessionId === identity.sessionId && value.workspace === identity.workspace);
      if (!request) return undefined;
      const [eventId, observedRequest] = request;
      const generation = inputGeneration;
      observed.delete(eventId);
      const before = await nativeTask(host, action.taskId);
      if (!before || (before.metadata !== undefined && before.metadata !== null &&
          typeof before.metadata === "object" && "orquesta" in before.metadata)) return undefined;
      const subject = taskText(before, ["subject", "title", "content", "text", "task"]);
      const description = typeof before.description === "string" ? before.description : "";
      const message = [
        `Human request:\n${observedRequest.text}`,
        `Workspace: ${identity.workspace}`,
        `Native task #${action.taskId}: ${subject}${description ? `\nDescription: ${description}` : ""}`,
        `Proposed scope: ${String(action.track)} track; ${action.kind}; ${action.intent}.`,
        `Acceptance criteria:\n${action.criteria.map((criterion) => `- ${criterion.id}: ${criterion.evidenceKinds.join(", ")}`).join("\n") || "(none)"}`,
        "Approve this exact task scope?",
      ].join("\n\n");
      if (await host.ui.confirm("Authorize Orquesta execution", message) !== true || inputGeneration !== generation) return undefined;
      const after = await nativeTask(host, action.taskId);
      if (generation !== inputGeneration || !after || after.status !== before.status || taskText(after, ["subject", "title", "content", "text", "task"]) !== subject ||
          (typeof after.description === "string" ? after.description : "") !== description ||
          JSON.stringify(after.metadata ?? null) !== JSON.stringify(before.metadata ?? null)) return undefined;
      const grant = { source: "user-message" as const, eventId };
      approved.set(eventId, {
        ...identity, taskId: action.taskId, subject, description, kind: action.kind, track: action.track,
        intent: action.intent, criteria: criteriaText(action),
      });
      if (approved.size > 256) approved.delete(approved.keys().next().value!);
      return grant;
    },

    validateAuthorization(ctx: unknown, task: NativeTodoTask,
      action: Extract<OrquestaToolAction, { action: "initialize" }>, authorization: UserAuthorizationRef | undefined): boolean {
      const identity = hostIdentity(ctx);
      const grant = authorization && approved.get(authorization.eventId);
      return !!identity && !!grant && sameApproval(grant, identity, task, action, authorization);
    },
  };
}
