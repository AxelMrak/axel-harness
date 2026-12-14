import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const piPackageRoot = process.env.PI_CODING_AGENT_PACKAGE;
if (!piPackageRoot) throw new Error("Set PI_CODING_AGENT_PACKAGE to the installed Pi 1.8.0 package root");
const piManifest = JSON.parse(readFileSync(join(piPackageRoot, "package.json"), "utf8"));
assert.equal(piManifest.version, "1.8.0", "the run test is pinned to Pi 1.8.0");
const pi = await import(pathToFileURL(join(piPackageRoot, "dist/index.js")).href);
const aiRoot = join(piPackageRoot, "..", "..", "@earendil-works", "pi-ai");
const eventStreamApi = await import(pathToFileURL(join(aiRoot, "dist/utils/event-stream.js")).href);
const typeboxRoot = join(piPackageRoot, "..", "..", "typebox", "build", "index.mjs");
const { Type } = await import(pathToFileURL(typeboxRoot).href);
const { createOrquestaAdapter, createOrquestaToolDefinition } = await import(new URL("../src/orquesta/pi-adapter.ts", import.meta.url));
const { createTaskState } = await import(new URL("../src/orquesta/state.ts", import.meta.url));
const { createSkillRouter } = await import(new URL("../src/skills/router.ts", import.meta.url));

function model(provider, id) {
  return {
    id, name: id, api: "openai-completions", provider, baseUrl: "http://synthetic.invalid",
    reasoning: false, input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024,
  };
}

function assistantMessage(modelInfo, content, stopReason) {
  const textLength = content.filter((part) => part.type === "text").reduce((sum, part) => sum + part.text.length, 0);
  return {
    role: "assistant", api: modelInfo.api, provider: modelInfo.provider, model: modelInfo.id,
    content, stopReason, timestamp: Date.now(),
    usage: {
      input: 1, output: textLength + content.filter((part) => part.type === "toolCall").length,
      cacheRead: 0, cacheWrite: 0, totalTokens: textLength + 1,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

function toolCall(id, name, args) {
  return { type: "toolCall", id, name, arguments: args };
}

function providerStream(modelInfo, calls, skillPath, skillBody) {
  return (_model, context) => {
    const stream = eventStreamApi.createAssistantMessageEventStream();
    const index = calls.length;
    calls.push(index);
    if (index === 0) {
      const call = toolCall("discover-call", "orquesta", {
        action: "discover-skills", taskId: 7,
        query: "relational database migration schema changes rollback verification",
      });
      const partial = assistantMessage(modelInfo, [], "pending");
      partial.content = [call];
      stream.push({ type: "start", partial });
      stream.push({ type: "toolcall_start", contentIndex: 0, partial });
      stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial });
      stream.push({ type: "done", reason: "toolUse", message: assistantMessage(modelInfo, [call], "toolUse") });
      return stream;
    }
    if (index === 1) {
      const transcript = JSON.stringify(context);
      assert.ok(transcript.includes(skillPath), "the Orquesta tool result exposes a canonical reference");
      assert.ok(!transcript.includes(skillBody), "discovery does not return the skill body");
      const call = toolCall("native-read-call", "read", { path: skillPath });
      const partial = assistantMessage(modelInfo, [call], "pending");
      stream.push({ type: "start", partial });
      stream.push({ type: "toolcall_start", contentIndex: 0, partial });
      stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial });
      stream.push({ type: "done", reason: "toolUse", message: assistantMessage(modelInfo, [call], "toolUse") });
      return stream;
    }
    assert.ok(JSON.stringify(context).includes(skillBody), "the native read result is available on the next turn");
    const text = "Applied the discovered migration guidance.";
    const partial = assistantMessage(modelInfo, [{ type: "text", text }], "pending");
    stream.push({ type: "start", partial });
    stream.push({ type: "text_start", contentIndex: 0, partial });
    stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial });
    stream.push({ type: "text_end", contentIndex: 0, content: text, partial });
    stream.push({ type: "done", reason: "stop", message: assistantMessage(modelInfo, [{ type: "text", text }], "stop") });
    return stream;
  };
}

test("Lead discovers and natively reads an authorized skill within one Pi agent run", async (t) => {
  const fixture = mkdtempSync(join(tmpdir(), "orquesta-skill-discovery-run-"));
  const cwd = join(fixture, "workspace");
  const agentDir = join(fixture, "agent");
  const library = join(fixture, "library");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  const skillPath = join(library, "database-migrations", "SKILL.md");
  const skillBody = "Synthetic migration skill body; use rollback verification.";
  mkdirSync(join(library, "database-migrations"), { recursive: true });
  writeFileSync(skillPath, `---\nname: database-migrations\ndescription: Relational database migration schema changes and rollback verification\n---\n${skillBody}\n`);
  t.after(() => rmSync(fixture, { recursive: true, force: true }));

  const router = await createSkillRouter({ libraryRoot: library, nativeSkillPaths: [] });
  t.after(() => router.close());
  const canonicalPath = await import("node:fs/promises").then(({ realpath }) => realpath(skillPath));
  const manifest = {
    version: 1,
    entries: [{
      id: "canonical-library:database-migrations/SKILL.md",
      name: "database-migrations",
      canonicalPath,
      scopes: ["root-turn"],
      description: "Authorized synthetic migration guidance",
      version: 1,
    }],
  };
  const adapter = createOrquestaAdapter({ router, getAuthorizationManifest: () => manifest });
  const workspaceId = "ws-synthetic-run";
  let task = {
    id: 7,
    status: "in_progress",
    metadata: {
      orquesta: createTaskState({
        taskId: 7, workspaceId, track: "FAST", kind: "implementation", intent: "advisory",
        phase: "execute", revisionBinding: { code: "code-a", environment: "synthetic" }, criteria: [],
      }),
    },
  };

  const todoTool = {
    name: "todo", label: "Synthetic todo", description: "Read current synthetic task metadata.",
    parameters: Type.Object({ action: Type.String(), id: Type.Integer() }, { additionalProperties: true }),
    async execute(_id, params) {
      if (params.action !== "get" || params.id !== task.id) {
        return { content: [{ type: "text", text: "unsupported" }], details: { error: "unsupported" }, isError: true };
      }
      return { content: [{ type: "text", text: "task snapshot" }], details: { tasks: [structuredClone(task)] } };
    },
  };
  const orquestaTool = createOrquestaToolDefinition(
    Type.Object({
      action: Type.String(), taskId: Type.Integer(), query: Type.Optional(Type.String()),
    }, { additionalProperties: true }),
    adapter,
    (context) => ({
      sessionKey: context.sessionManager.getSessionId(),
      workspaceId,
      currentRevision: { code: "code-a", environment: "synthetic" },
      nativeReaderAvailable: context.tools.some((tool) => tool.name === "read"),
      executeTodo: (command) => context.executeTool("todo", command),
    }),
  );

  const calls = [];
  const runtime = await pi.ModelRuntime.create({
    authPath: join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false,
  });
  const modelInfo = model("synthetic-discovery", "offline");
  runtime.registerProvider("synthetic-discovery", {
    api: "openai-completions", apiKey: "synthetic-only",
    streamSimple: providerStream(modelInfo, calls, canonicalPath, skillBody),
    models: [{ ...modelInfo, type: "chat" }],
  });
  const selectedModel = runtime.getModel("synthetic-discovery", "offline");
  assert.ok(selectedModel);

  const settingsManager = pi.SettingsManager.create(cwd, agentDir);
  const resourceLoader = new pi.DefaultResourceLoader({
    cwd, agentDir, settingsManager, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  await resourceLoader.reload();
  const { session } = await pi.createAgentSession({
    cwd, agentDir, modelRuntime: runtime, model: selectedModel, resourceLoader,
    sessionManager: pi.SessionManager.inMemory(), settingsManager,
    tools: ["read", "todo", "orquesta"], customTools: [todoTool, orquestaTool],
  });
  t.after(() => session.dispose());
  let agentStarts = 0;
  session.subscribe((event) => { if (event.type === "agent_start") agentStarts += 1; });

  await session.prompt("Discover the relevant migration skill, read it with the native reader, then apply its guidance.");

  assert.equal(calls.length, 3, "the single continuous run made three provider requests");
  assert.equal(agentStarts, 1, "skill discovery and native reading occurred inside one agent run");
  assert.equal(session.getLastAssistantText(), "Applied the discovered migration guidance.");
  assert.ok(task.metadata.orquesta, "discovery did not mutate Orquesta task state");
  await runtime.settleCredentialWrites();
});
