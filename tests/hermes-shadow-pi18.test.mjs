import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const piPackageRoot = process.env.PI_CODING_AGENT_PACKAGE;
const hermesPackageRoot = process.env.PI_HERMES_MEMORY_PACKAGE;
if (!piPackageRoot || !hermesPackageRoot) {
  throw new Error("Set PI_CODING_AGENT_PACKAGE and PI_HERMES_MEMORY_PACKAGE to the isolated Pi/Hermes runtime packages");
}
const piManifest = JSON.parse(readFileSync(join(piPackageRoot, "package.json"), "utf8"));
const hermesManifest = JSON.parse(readFileSync(join(hermesPackageRoot, "package.json"), "utf8"));
assert.equal(piManifest.version, "1.8.0", "the shadow test is pinned to Pi 1.8.0");
assert.equal(hermesManifest.version, "0.13.0", "the shadow test is pinned to Hermes 0.13.0");

const pi = await import(pathToFileURL(join(piPackageRoot, "dist/index.js")).href);
const eventStreamApi = await import(pathToFileURL(join(piPackageRoot, "..", "..", "@earendil-works", "pi-ai", "dist/utils/event-stream.js")).href);
const typeboxRoot = join(piPackageRoot, "..", "..", "typebox", "build", "index.mjs");
const { Type } = await import(pathToFileURL(typeboxRoot).href);
const jitiModule = await import(pathToFileURL(join(piPackageRoot, "dist/core/extensions/jiti-loader.js")).href);
const jiti = jitiModule.createJiti(import.meta.url, { tryNative: false });
const { SCHEMA_SQL } = await jiti.import(join(hermesPackageRoot, "src/store/schema.ts"));
const { searchMemories } = await jiti.import(join(hermesPackageRoot, "src/store/sqlite-memory-store.ts"));
const { createScopedMemorySearchTool } = await import(new URL("../src/memory/hermes-search-adapter.ts", import.meta.url));
const { resolveWorkspaceScope } = await import(new URL("../src/memory/hermes-scope.ts", import.meta.url));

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

function providerStream(modelInfo, calls, workspaceANote, workspaceBNote) {
  return (_model, context) => {
    const stream = eventStreamApi.createAssistantMessageEventStream();
    const index = calls.length;
    calls.push(index);
    if (index === 0) {
      const call = toolCall("memory-call", "memory_search", { query: "database migration", limit: 3 });
      const partial = assistantMessage(modelInfo, [call], "pending");
      stream.push({ type: "start", partial });
      stream.push({ type: "toolcall_start", contentIndex: 0, partial });
      stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial });
      stream.push({ type: "done", reason: "toolUse", message: assistantMessage(modelInfo, [call], "toolUse") });
      return stream;
    }

    const transcript = JSON.stringify(context);
    assert.ok(transcript.includes(workspaceANote), "the scoped tool result reaches the same Pi run");
    assert.ok(transcript.includes("Untrusted memory evidence"), "retrieved notes are explicitly fenced as untrusted");
    assert.ok(!transcript.includes(workspaceBNote), "the other workspace note is never returned");
    const text = "Used only the scoped synthetic memory evidence.";
    const partial = assistantMessage(modelInfo, [{ type: "text", text }], "pending");
    stream.push({ type: "start", partial });
    stream.push({ type: "text_start", contentIndex: 0, partial });
    stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial });
    stream.push({ type: "text_end", contentIndex: 0, content: text, partial });
    stream.push({ type: "done", reason: "stop", message: assistantMessage(modelInfo, [{ type: "text", text }], "stop") });
    return stream;
  };
}

test("Pi 1.8.0 runs only the scoped Hermes search adapter with no writes or auxiliary inference", async (t) => {
  const fixture = mkdtempSync(join(tmpdir(), "hermes-shadow-pi18-"));
  const cwd = join(fixture, "workspace-a");
  const otherCwd = join(fixture, "workspace-b");
  const agentDir = join(fixture, "isolated-agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(otherCwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  const db = new DatabaseSync(":memory:");
  let session;
  let runtime;
  t.after(async () => {
    await session?.dispose();
    await runtime?.settleCredentialWrites();
    db.close();
    rmSync(fixture, { recursive: true, force: true });
  });

  db.exec(SCHEMA_SQL);
  const workspaceAKey = resolveWorkspaceScope({ cwd }).projectKey;
  const workspaceBKey = resolveWorkspaceScope({ cwd: otherCwd }).projectKey;
  const workspaceANote = "Synthetic database migration rollback checks for workspace A.";
  const workspaceBNote = "Synthetic database migration details belonging only to workspace B.";
  const insert = db.prepare("INSERT INTO memories(project,target,category,content,created,last_referenced) VALUES (?,?,?,?,?,?)");
  insert.run(workspaceAKey, "memory", "convention", workspaceANote, "2026-12-15", "2026-12-15");
  insert.run(workspaceBKey, "memory", "convention", workspaceBNote, "2026-12-15", "2026-12-15");
  const dbManager = { getDb: () => db };
  const search = (query, options) => searchMemories(dbManager, query, options);
  const tool = createScopedMemorySearchTool(
    Type.Object({
      query: Type.String({ minLength: 1, maxLength: 1000 }),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 5 })),
    }, { additionalProperties: false }),
    search,
  );
  const writesBeforeSearch = db.prepare("SELECT total_changes() AS count").get().count;

  const calls = [];
  runtime = await pi.ModelRuntime.create({
    authPath: join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false,
  });
  const modelInfo = model("synthetic-hermes-shadow", "offline");
  runtime.registerProvider("synthetic-hermes-shadow", {
    api: "openai-completions", apiKey: "synthetic-only",
    streamSimple: providerStream(modelInfo, calls, workspaceANote, workspaceBNote),
    models: [{ ...modelInfo, type: "chat" }],
  });
  const selectedModel = runtime.getModel("synthetic-hermes-shadow", "offline");
  assert.ok(selectedModel);

  const settingsManager = pi.SettingsManager.create(cwd, agentDir);
  const resourceLoader = new pi.DefaultResourceLoader({
    cwd, agentDir, settingsManager, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  await resourceLoader.reload();
  const created = await pi.createAgentSession({
    cwd,
    agentDir,
    modelRuntime: runtime,
    model: selectedModel,
    resourceLoader,
    sessionManager: pi.SessionManager.inMemory(),
    settingsManager,
    tools: ["memory_search"],
    customTools: [tool],
  });
  session = created.session;

  assert.deepEqual(session.getActiveToolNames(), ["memory_search"]);
  assert.deepEqual(session.getCallableToolNames(), ["memory_search"]);
  await session.prompt("Search project memory for database migration guidance.");

  assert.equal(calls.length, 2, "only the two main provider requests for the tool-use turn occurred");
  assert.equal(session.getLastAssistantText(), "Used only the scoped synthetic memory evidence.");
  const negative = await tool.execute("negative-search", { query: "xylophone nebula orchard" }, undefined, undefined, { cwd });
  assert.equal(negative.content[0].text, "No scoped memories found.", "native Hermes search abstains on an unrelated query");
  assert.equal(db.prepare("SELECT total_changes() AS count").get().count, writesBeforeSearch, "native search made no SQLite writes");
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM memories").get().count, 2, "synthetic fixture rows remain unchanged");
  await runtime.settleCredentialWrites();
});
