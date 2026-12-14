import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const piPackageRoot = process.env.PI_CODING_AGENT_PACKAGE;
if (!piPackageRoot) throw new Error("Set PI_CODING_AGENT_PACKAGE to the installed Pi package root");
const piManifest = JSON.parse(readFileSync(join(piPackageRoot, "package.json"), "utf8"));
assert.equal(piManifest.version, "1.8.0", "the synthetic fallback test is pinned to Pi 1.8.0");
const pi = await import(pathToFileURL(join(piPackageRoot, "dist/index.js")).href);
const piNodeModules = join(piPackageRoot, "..", "..");
const { createJiti } = await import(pathToFileURL(join(piNodeModules, "jiti/lib/jiti.mjs")).href);
const aiRoot = join(piNodeModules, "@earendil-works/pi-ai");
const eventStreamApi = await import(pathToFileURL(join(aiRoot, "dist/utils/event-stream.js")).href);
const home = process.env.HOME;
const fallbackPackageRoot = process.env.PI_MODEL_FALLBACK_PACKAGE ?? join(home, ".pi/agent/npm/node_modules/pi-model-fallback");
const extensionLoader = createJiti(join(fallbackPackageRoot, "extensions/index.ts"), {
  alias: {
    "@earendil-works/pi-coding-agent": join(piPackageRoot, "dist/index.js"),
    "@earendil-works/pi-tui": join(piNodeModules, "@earendil-works/pi-tui/dist/index.js"),
    typebox: join(piNodeModules, "typebox/build/index.mjs"),
  },
});
const fallbackModule = await extensionLoader.import(join(fallbackPackageRoot, "extensions/index.ts"));

function model(provider, id) {
  return {
    id,
    name: id,
    api: "openai-completions",
    provider,
    baseUrl: "http://synthetic.invalid",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 8192,
    maxTokens: 1024,
  };
}

function assistantMessage(model, text, stopReason) {
  return {
    role: "assistant",
    api: model.api,
    provider: model.provider,
    model: model.id,
    content: text ? [{ type: "text", text }] : [],
    stopReason,
    timestamp: Date.now(),
    usage: { input: 1, output: text.length, cacheRead: 0, cacheWrite: 0, totalTokens: text.length + 1,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
}

function syntheticProviderStream(calls, responseStatuses) {
  return (model, _context, options) => {
    calls.push(`${model.provider}/${model.id}`);
    const stream = eventStreamApi.createAssistantMessageEventStream();
    const status = model.provider === "synthetic-source" ? 429 : 200;
    void Promise.resolve(options?.onResponse?.({ status, headers: {} }, model)).then(() => {
      responseStatuses.push(status);
      if (status === 429) {
        stream.push({
          type: "error",
          reason: "error",
          error: { ...assistantMessage(model, "", "error"), errorMessage: "synthetic HTTP 429 rate limit" },
        });
        return;
      }
      const text = "synthetic fallback response";
      const partial = assistantMessage(model, "", "pending");
      stream.push({ type: "start", partial });
      stream.push({ type: "text_start", contentIndex: 0, partial });
      stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial });
      stream.push({ type: "text_end", contentIndex: 0, content: text, partial });
      stream.push({ type: "done", reason: "stop", message: assistantMessage(model, text, "stop") });
    }).catch((error) => {
      stream.push({ type: "error", reason: "error", error: { ...assistantMessage(model, "", "error"), errorMessage: String(error) } });
    });
    return stream;
  };
}

test("Pi model-fallback switches to an isolated synthetic provider after HTTP 429", async (t) => {
  const fixture = mkdtempSync(join(tmpdir(), "orquesta-provider-fallback-"));
  const cwd = join(fixture, "workspace");
  const agentDir = join(fixture, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  t.after(() => rmSync(fixture, { recursive: true, force: true }));

  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });

  mkdirSync(join(agentDir, "model-fallback"), { recursive: true });
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ retry: { enabled: false, provider: { maxRetries: 0 } } }));
  writeFileSync(join(agentDir, "model-fallback/config.json"), JSON.stringify({
    version: 1,
    enabled: true,
    autoRetry: true,
    rules: [{
      name: "synthetic-429",
      matchProviders: ["synthetic-source"],
      statuses: [429],
      cooldownMs: 60000,
      fallback: { provider: "synthetic-target", model: "ok" },
    }],
  }));

  const calls = [];
  const responseStatuses = [];
  const streamSimple = syntheticProviderStream(calls, responseStatuses);
  const runtime = await pi.ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  runtime.registerProvider("synthetic-source", {
    api: "openai-completions",
    apiKey: "synthetic-test-only",
    streamSimple,
    models: [{ ...model("synthetic-source", "limited"), type: "chat" }],
  });
  runtime.registerProvider("synthetic-target", {
    api: "openai-completions",
    apiKey: "synthetic-test-only",
    streamSimple,
    models: [{ ...model("synthetic-target", "ok"), type: "chat" }],
  });
  const sourceModel = runtime.getModel("synthetic-source", "limited");
  assert.ok(sourceModel, "synthetic source model registered without external credentials");

  const settingsManager = pi.SettingsManager.create(cwd, agentDir);
  const resourceLoader = new pi.DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    extensionFactories: [fallbackModule.default],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await resourceLoader.reload();
  const { session } = await pi.createAgentSession({
    cwd,
    agentDir,
    modelRuntime: runtime,
    model: sourceModel,
    resourceLoader,
    sessionManager: pi.SessionManager.inMemory(),
    settingsManager,
    noTools: "all",
  });
  t.after(() => session.dispose());

  await session.prompt("Reply with the synthetic fallback response.");

  assert.deepEqual(calls, ["synthetic-source/limited", "synthetic-target/ok"]);
  assert.deepEqual(responseStatuses, [429, 200]);
  assert.equal(session.model?.provider, "synthetic-target");
  assert.equal(session.getLastAssistantText(), "synthetic fallback response");
  await runtime.settleCredentialWrites();
});
