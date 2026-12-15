import assert from "node:assert/strict";
import test from "node:test";
import { createHostConfirmation } from "../src/orquesta/pi-confirmation.ts";
import { createOrquestaAdapter } from "../src/orquesta/pi-adapter.ts";

function context(confirm: (title: string, message: string) => Promise<boolean> = async () => true): any {
  return {
    cwd: process.cwd(),
    sessionManager: { getSessionId: () => "session-a" },
    hasUI: true,
    ui: { confirm },
    executeTool: async (_name: string, input: any) => ({
      isError: false,
      result: { details: { tasks: [{ id: input.id, status: "pending", subject: "Native task subject", description: "Native task description", metadata: {} }] } },
    }),
  };
}

const action: import("../src/orquesta/pi-adapter.ts").OrquestaToolAction & { action: "initialize" } = {
  action: "initialize",
  taskId: 4,
  intent: "authorized-execution",
  track: "STANDARD",
  kind: "implementation",
  criteria: [{ id: "tests-pass", evidenceKinds: ["executable-check"] }],
};

test("host confirmation requires an observed interactive request and displays exact scope", async () => {
  const prompts: string[] = [];
  const host = createHostConfirmation();
  const ctx = context(async (_title, message) => { prompts.push(message); return true; });
  host.observe("user-ref-a", ctx, { source: "interactive", text: "Please implement feature X" });
  const grant = await host.authorize(ctx, action);
  assert.deepEqual(grant, { source: "user-message", eventId: "user-ref-a" });
  assert.match(prompts[0], /Please implement feature X/u);
  assert.match(prompts[0], /task #4/u);
  assert.match(prompts[0], /Native task subject/u);
  assert.match(prompts[0], /Native task description/u);
  assert.match(prompts[0], /Workspace: /u);
  assert.match(prompts[0], /STANDARD/u);
  assert.match(prompts[0], /tests-pass/u);
});

test("RPC, missing UI, refusals, and unobserved requests fail closed", async () => {
  const host = createHostConfirmation();
  const ctx = context();
  host.observe("interactive-ref", ctx, { source: "interactive", text: "old request" });
  host.observe("rpc-ref", ctx, { source: "rpc", text: "run this" });
  assert.equal(await host.authorize(ctx, action), undefined);
  host.observe("interactive-ref", ctx, { source: "interactive", text: "run this" });
  assert.equal(await host.authorize({ ...ctx, hasUI: false }, action), undefined);
  const declined = createHostConfirmation();
  const no = context(async () => false);
  declined.observe("declined-ref", no, { source: "interactive", text: "run this" });
  assert.equal(await declined.authorize(no, action), undefined);
});

test("adapter rejects metadata substitution after a host-approved initialization", async () => {
  let task: any = { id: 4, status: "pending", subject: "Native task subject", description: "Native task description", metadata: {} };
  const outcome = () => ({ isError: false, result: { details: { tasks: [JSON.parse(JSON.stringify(task))] } } });
  const ctx = context();
  ctx.executeTool = async (_name: string, _input: unknown) => outcome();
  const host = createHostConfirmation();
  host.observe("request-1", ctx, { source: "interactive", text: "Implement X" });
  const grant = await host.authorize(ctx, action);
  assert.ok(grant);
  const adapterContext = {
    sessionKey: "session-a", workspaceId: "ws-1", currentRevision: { code: "code", environment: "env" },
    authorization: grant,
    validateAuthorization: async (nativeTask: any, requested: any) => host.validateAuthorization(ctx, nativeTask, requested, grant),
    executeTodo: async (command: any) => {
      if (command.action === "get") return outcome();
      task.metadata = { ...task.metadata, ...command.metadata };
      return outcome();
    },
  };
  const adapter = createOrquestaAdapter();
  await adapter.handle(adapterContext, action);
  const saved = task.metadata.orquesta;
  task.metadata.orquesta = { ...saved, criteria: [{ id: "forged", evidenceKinds: ["executable-check"] }] };
  await assert.rejects(adapter.handle(adapterContext, { action: "read", taskId: 4 }), /host-confirmed scope/u);
  await assert.rejects(adapter.handle(adapterContext, {
    action: "change-track", taskId: 4, expectedRevision: 0, track: "DEEP", reasonCode: "operator-request",
  }), /host-confirmed scope/u);
});

test("confirmation rejects changed scope and interactive input received while prompting", async () => {
  const host = createHostConfirmation();
  let finish!: (value: boolean) => void;
  const ctx = context(() => new Promise<boolean>((resolve) => { finish = resolve; }));
  host.observe("request", ctx, { source: "interactive", text: "Implement X" });
  const pending = host.authorize(ctx, action);
  await new Promise((resolve) => setImmediate(resolve));
  host.observe("new-request", ctx, { source: "interactive", text: "Different request" });
  finish(true);
  assert.equal(await pending, undefined);

  const approvedHost = createHostConfirmation();
  const approvedContext = context();
  approvedHost.observe("scope", approvedContext, { source: "interactive", text: "Implement X" });
  const grant = await approvedHost.authorize(approvedContext, action);
  assert.ok(grant);
  assert.equal(approvedHost.validateAuthorization(approvedContext,
    { id: 4, status: "pending", subject: "Native task subject", description: "Native task description" },
    { ...action, track: "DEEP" }, grant), false);
});

test("confirmation is bound to session, canonical workspace, task and exact scope", async () => {
  let confirmations = 0;
  const host = createHostConfirmation();
  const ctx = context(async () => { confirmations++; return true; });
  host.observe("first", ctx, { source: "interactive", text: "Implement X" });
  const first = await host.authorize(ctx, action);
  assert.ok(first);
  assert.equal(host.validateAuthorization(ctx, { id: 4, status: "pending", subject: "Native task subject", description: "Native task description" }, action, first), true);
  assert.equal(host.validateAuthorization(ctx, { id: 4, status: "pending", subject: "Forged task" }, action, first), false);
  host.observe("again", ctx, { source: "interactive", text: "Implement X" });
  assert.ok(await host.authorize(ctx, action));
  assert.equal(confirmations, 2);
  host.observe("task-five", ctx, { source: "interactive", text: "Implement X" });
  assert.ok(await host.authorize(ctx, { ...action, taskId: 5 }));
  host.observe("expanded", ctx, { source: "interactive", text: "Implement expanded scope" });
  assert.ok(await host.authorize(ctx, { ...action, criteria: [{ id: "expanded", evidenceKinds: ["executable-check"] }] }));
  assert.equal(confirmations, 4);
  ctx.executeTool = async (_name: string, input: { id: number }) => ({
    isError: false,
    result: { details: { tasks: [{ id: input.id, status: "pending", metadata: { orquesta: {} } }] } },
  });
  assert.equal(await host.authorize(ctx, action), undefined);
  assert.equal(confirmations, 4);
});
