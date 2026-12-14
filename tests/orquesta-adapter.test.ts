import assert from "node:assert/strict";
import test from "node:test";
import {
  createOrquestaAdapter,
  createOrquestaToolDefinition,
  registerPiToolResultObserver,
  registerPiUserMessageObserver,
} from "../src/orquesta/pi-adapter.ts";
import type { NativeTodoTask, OrquestaToolAction, OrquestaToolContext, PiToolResultEvent } from "../src/orquesta/pi-adapter.ts";
import type { RevisionBinding } from "../src/orquesta/types.ts";

class FakeTodoSession {
  task: NativeTodoTask;
  updateCount = 0;

  constructor(task: NativeTodoTask) {
    this.task = task;
  }

  snapshot(): NativeTodoTask {
    return JSON.parse(JSON.stringify(this.task)) as NativeTodoTask;
  }

  execute = async (input: unknown): Promise<unknown> => {
    const params = input as { action: string; id?: number; status?: string; metadata?: Record<string, unknown> };
    if (params.action === "get") {
      if (params.id !== this.task.id) return this.outcome({ tasks: [], nextId: this.task.id + 1 });
      return this.outcome({ tasks: [this.snapshot()], nextId: this.task.id + 1 });
    }
    if (params.action === "update" && params.id === this.task.id) {
      this.updateCount += 1;
      this.task = {
        ...this.task,
        ...(params.status ? { status: params.status as NativeTodoTask["status"] } : {}),
        ...(params.metadata ? { metadata: { ...(this.task.metadata ?? {}), ...params.metadata } } : {}),
      };
      return this.outcome({ tasks: [this.snapshot()], nextId: this.task.id + 1 });
    }
    return { isError: true, result: { isError: true, details: { error: "unsupported fake todo operation" } } };
  };

  private outcome(details: unknown) {
    return { isError: false, result: { details } };
  }
}

const revision: RevisionBinding = { code: "code-a", environment: "env-a" };

function makeContext(sessionKey: string, session: FakeTodoSession, currentRevision = revision, workspaceId = "ws-1"): OrquestaToolContext {
  return {
    sessionKey,
    workspaceId,
    currentRevision,
    authorization: { source: "user-message", eventId: "user-event-1" },
    executeTodo: session.execute,
  };
}

function makeSession(id = 7, workspaceId = "ws-1"): FakeTodoSession {
  return new FakeTodoSession({
    id,
    status: "pending",
    metadata: { keep: "existing metadata", workspaceId },
  });
}

function initializeAction(taskId = 7): OrquestaToolAction {
  return {
    action: "initialize",
    taskId,
    track: "STANDARD",
    kind: "implementation",
    intent: "authorized-execution",
    criteria: [{ id: "acceptance", evidenceKinds: ["executable-check"] }],
  };
}

test("state tool stores versioned metadata through native todo and preserves unrelated metadata", async () => {
  const adapter = createOrquestaAdapter();
  const session = makeSession();
  const context = makeContext("session-a", session);

  const initialized = await adapter.handle(context, initializeAction());
  assert.equal(initialized.state?.revision, 0);
  const metadata = session.task.metadata as Record<string, unknown>;
  assert.equal(metadata.keep, "existing metadata");
  assert.equal(metadata.workspaceId, "ws-1");
  assert.equal((metadata.orquesta as { schemaVersion: number }).schemaVersion, 1);

  const changed = await adapter.handle(context, {
    action: "change-track",
    taskId: 7,
    expectedRevision: 0,
    track: "DEEP",
    reasonCode: "risk-discovered",
  });
  assert.equal(changed.state?.track, "DEEP");
  assert.equal(changed.state?.revision, 1);
  assert.equal(session.updateCount, 2);
  assert.equal(session.task.status, "pending");

  await assert.rejects(
    adapter.handle(context, { action: "change-track", taskId: 7, expectedRevision: 0, track: "STANDARD", reasonCode: "operator-request" }),
    /stale revision/,
  );
  assert.equal(session.updateCount, 2);
});

test("concurrent adapter writes serialize and reject a stale competing revision", async () => {
  const adapter = createOrquestaAdapter();
  const session = makeSession();
  const context = makeContext("session-a", session);
  await adapter.handle(context, initializeAction());

  const outcomes = await Promise.allSettled([
    adapter.handle(context, { action: "change-track", taskId: 7, expectedRevision: 0, track: "DEEP", reasonCode: "risk-discovered" }),
    adapter.handle(context, { action: "change-track", taskId: 7, expectedRevision: 0, track: "FAST", reasonCode: "operator-request" }),
  ]);

  assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
  assert.equal(outcomes.filter((outcome) => outcome.status === "rejected").length, 1);
  assert.equal(session.updateCount, 2);
});

test("session-local todo snapshots isolate same task IDs across parent and child sessions", async () => {
  const adapter = createOrquestaAdapter();
  const parent = makeSession(1, "ws-parent");
  const child = makeSession(1, "ws-child");
  const parentContext = makeContext("parent-session", parent, revision, "ws-parent");
  const childContext = makeContext("child-session", child, revision, "ws-child");

  await adapter.handle(parentContext, initializeAction(1));
  await adapter.handle(childContext, initializeAction(1));
  await adapter.handle(childContext, {
    action: "change-track",
    taskId: 1,
    expectedRevision: 0,
    track: "DEEP",
    reasonCode: "risk-discovered",
  });

  const parentState = await adapter.handle(parentContext, { action: "read", taskId: 1 });
  const childState = await adapter.handle(childContext, { action: "read", taskId: 1 });
  assert.equal(parentState.state?.track, "STANDARD");
  assert.equal(childState.state?.track, "DEEP");
});

test("workspace-mismatched state and evidence sources fail closed", async () => {
  const adapter = createOrquestaAdapter();
  const session = makeSession();
  const context = makeContext("session-a", session);
  await adapter.handle(context, initializeAction());

  const otherWorkspace = makeContext("session-a", session, revision, "ws-other");
  await assert.rejects(adapter.handle(otherWorkspace, { action: "read", taskId: 7 }), /different workspace/);

  const sourceRef = adapter.observeToolResult("session-a", { toolCallId: "foreign/1", toolName: "bash", isError: false }, revision, "ws-other");
  assert.equal(adapter.listObserved("session-a", "ws-1").length, 0);
  assert.equal(adapter.listObserved("session-a", "ws-other").length, 1);
  await assert.rejects(adapter.handle(context, {
    action: "record-evidence",
    taskId: 7,
    expectedRevision: 0,
    evidenceId: "ev-foreign",
    criterionId: "acceptance",
    kind: "executable-check",
    result: "satisfies",
    sourceRef,
  }), /different workspace/);
});

test("state survives native todo JSON snapshots and malformed metadata fails closed", async () => {
  const adapter = createOrquestaAdapter();
  const original = makeSession();
  const context = makeContext("session-a", original);
  await adapter.handle(context, initializeAction());

  const replayed = new FakeTodoSession(original.snapshot());
  const replayedContext = makeContext("session-a", replayed);
  const read = await adapter.handle(replayedContext, { action: "read", taskId: 7 });
  assert.equal(read.state?.taskId, 7);
  assert.equal(read.state?.revision, 0);

  replayed.task.metadata = { ...(replayed.task.metadata as Record<string, unknown>), orquesta: { schemaVersion: 99 } };
  await assert.rejects(adapter.handle(replayedContext, { action: "read", taskId: 7 }), /schemaVersion/);
});

test("tool-result observations expose opaque references only and do not accept evidence automatically", async () => {
  const adapter = createOrquestaAdapter();
  const session = makeSession();
  const context = makeContext("session-a", session);
  await adapter.handle(context, initializeAction());
  const event: PiToolResultEvent = { toolCallId: "parent-call/1", toolName: "bash", isError: false };
  const sourceRef = adapter.observeToolResult("session-a", event, revision, "ws-1");
  const listed = await adapter.handle(context, { action: "list-observed" });

  assert.notEqual(sourceRef, event.toolCallId);
  assert.equal(listed.observed?.length, 1);
  assert.equal(listed.observed?.[0].sourceRef, sourceRef);
  assert.equal("content" in listed.observed![0], false);
  assert.equal(((session.task.metadata as Record<string, unknown>).orquesta as { evidence: unknown[] }).evidence.length, 0);
});

test("evidence requires an observed, non-error source and binds to its observed revision", async () => {
  const adapter = createOrquestaAdapter();
  const session = makeSession();
  const context = makeContext("session-a", session);
  await adapter.handle(context, initializeAction());

  const unobserved = "tool-unobserved";
  await assert.rejects(adapter.handle(context, {
    action: "record-evidence",
    taskId: 7,
    expectedRevision: 0,
    evidenceId: "ev-1",
    criterionId: "acceptance",
    kind: "executable-check",
    result: "satisfies",
    sourceRef: unobserved,
  }), /observed source/);

  const failedRef = adapter.observeToolResult("session-a", { toolCallId: "failed/1", toolName: "bash", isError: true }, revision, "ws-1");
  await assert.rejects(adapter.handle(context, {
    action: "record-evidence",
    taskId: 7,
    expectedRevision: 0,
    evidenceId: "ev-2",
    criterionId: "acceptance",
    kind: "executable-check",
    result: "satisfies",
    sourceRef: failedRef,
  }), /failed tool result/);

  const successfulRef = adapter.observeToolResult("session-a", { toolCallId: "passed/1", toolName: "bash", isError: false }, revision, "ws-1");
  const recorded = await adapter.handle(context, {
    action: "record-evidence",
    taskId: 7,
    expectedRevision: 0,
    evidenceId: "ev-3",
    criterionId: "acceptance",
    kind: "executable-check",
    result: "satisfies",
    sourceRef: successfulRef,
  });
  assert.equal(recorded.state?.evidence[0].revision.code, "code-a");
  assert.equal(recorded.state?.revision, 1);
});

test("Pi bridge observes without rewriting and exposes a state-only tool definition", async () => {
  const adapter = createOrquestaAdapter();
  const session = makeSession();
  const context = makeContext("session-a", session);
  let observed: ((event: PiToolResultEvent, context: unknown) => void) | undefined;
  let unsubscribed = false;
  const unsubscribe = registerPiToolResultObserver({
    on(event, handler) {
      assert.equal(event, "tool_result");
      observed = handler;
      return () => { unsubscribed = true; };
    },
  }, adapter, {
    sessionKey: () => "session-a",
    revision: () => revision,
    workspaceId: () => "ws-1",
  });

  const event: PiToolResultEvent = { toolCallId: "tool/1", toolName: "bash", isError: false };
  assert.equal(observed?.(event, {}), undefined);
  assert.equal(event.toolCallId, "tool/1");
  assert.equal(adapter.listObserved("session-a", "ws-1").length, 1);

  const tool = createOrquestaToolDefinition({ type: "object" }, adapter, () => context);
  assert.equal(tool.name, "orquesta");
  const result = await tool.execute("orquesta-call", initializeAction(), undefined, undefined, {});
  assert.equal(result.details.state?.taskId, 7);
  assert.match(result.content[0].text, /schemaVersion/u);
  unsubscribe();
  assert.equal(unsubscribed, true);
});

test("Pi user input observer stores opaque provenance and ignores extension input", () => {
  const adapter = createOrquestaAdapter();
  let inputHandler: ((event: { source: "interactive" | "rpc" | "extension"; text: string }, context: unknown) => void) | undefined;
  let sourceRef: string | undefined;
  const unsubscribe = registerPiUserMessageObserver({
    on(event, handler) {
      assert.equal(event, "input");
      inputHandler = handler;
      return () => {};
    },
  }, adapter, {
    sessionKey: () => "session-a",
    revision: () => revision,
    workspaceId: () => "ws-1",
  }, (observedSourceRef) => {
    sourceRef = observedSourceRef;
  });

  inputHandler?.({ source: "interactive", text: "authorize implementation" }, {});
  assert.match(sourceRef ?? "", /^user-[0-9a-f]{64}$/u);
  assert.equal(adapter.listObserved("session-a", "ws-1")[0].sourceType, "user-message");
  assert.equal(JSON.stringify(adapter.listObserved("session-a", "ws-1")).includes("authorize implementation"), false);

  inputHandler?.({ source: "extension", text: "synthetic instruction" }, {});
  assert.equal(adapter.listObserved("session-a", "ws-1").length, 1);
  unsubscribe();
});

test("a native completed status without evidence remains finished-unverified", async () => {
  const adapter = createOrquestaAdapter();
  const session = makeSession();
  const context = makeContext("session-a", session);
  await adapter.handle(context, initializeAction());
  await session.execute({ action: "update", id: 7, status: "completed" });

  const result = await adapter.handle(context, { action: "read", taskId: 7 });
  assert.equal(result.nativeOutcome, "finished-unverified");
  assert.equal(result.state?.outcome, "active");
});
