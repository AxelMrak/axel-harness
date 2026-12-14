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
assert.equal(piManifest.version, "1.8.0", "the holdout test is pinned to Pi 1.8.0");
assert.equal(hermesManifest.version, "0.13.0", "the holdout test is pinned to Hermes 0.13.0");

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

// Per-case mutable context read by the synthetic provider stream. Each case runs its own
// AgentSession so scope is derived from ctx.cwd through the real Pi tool lifecycle.
let current = {
  calls: [], query: "", scopedNote: "", foreignNote: "", expectResults: false,
};

function providerStream(modelInfo) {
  return (_model, _context) => {
    const stream = eventStreamApi.createAssistantMessageEventStream();
    const index = current.calls.length;
    current.calls.push(index);
    if (index === 0) {
      const call = toolCall("memory-call", "memory_search", { query: current.query, limit: 5 });
      const partial = assistantMessage(modelInfo, [call], "pending");
      stream.push({ type: "start", partial });
      stream.push({ type: "toolcall_start", contentIndex: 0, partial });
      stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial });
      stream.push({ type: "done", reason: "toolUse", message: assistantMessage(modelInfo, [call], "toolUse") });
      return stream;
    }

    const transcript = JSON.stringify(_context);
    if (current.expectResults) {
      assert.ok(transcript.includes(current.scopedNote), "the scoped memory result reaches the same Pi run");
      assert.ok(transcript.includes("Untrusted memory evidence"), "retrieved notes are fenced as untrusted evidence");
      assert.ok(!transcript.includes(current.foreignNote), "the foreign workspace note is never returned");
    }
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

test("Hermes memory adapter holdout evaluation through the Pi 1.8.0 tool lifecycle", async (t) => {
  const fixture = mkdtempSync(join(tmpdir(), "hermes-holdout-eval-"));
  const alphaCwd = join(fixture, "workspace-alpha");
  const betaCwd = join(fixture, "workspace-beta");
  const agentDir = join(fixture, "isolated-agent");
  mkdirSync(alphaCwd, { recursive: true });
  mkdirSync(betaCwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  const db = new DatabaseSync(":memory:");
  const sessions = [];
  let runtime;
  t.after(async () => {
    for (const session of sessions) await session?.dispose();
    await runtime?.settleCredentialWrites();
    db.close();
    rmSync(fixture, { recursive: true, force: true });
  });

  db.exec(SCHEMA_SQL);
  const insert = db.prepare("INSERT INTO memories(project,target,category,content,created,last_referenced) VALUES (?,?,?,?,?,?)");
  const alphaKey = resolveWorkspaceScope({ cwd: alphaCwd }).projectKey;
  const betaKey = resolveWorkspaceScope({ cwd: betaCwd }).projectKey;

  const alphaNotes = [
    "Terrarium moss hydration schedule for closed ecosystems",
    "Springtail culture maintenance in bioactive terrariums",
    "UVB lighting requirements for reptile vivarium setups",
    "Cork bark substrate preparation for arboreal enclosures",
    "Cross ventilation design for sealed terrarium housings",
  ];
  const betaNotes = [
    "Substrate layering and drainage for planted vivariums",
    "Koi pond filtration and nitrogen cycle management",
    "Succulent propagation in open trays",
    "Desert reptile thermal gradient setup",
  ];
  for (const content of alphaNotes) insert.run(alphaKey, "memory", "convention", content, "2026-12-15", "2026-12-15");
  for (const content of betaNotes) insert.run(betaKey, "memory", "convention", content, "2026-12-15", "2026-12-15");

  const dbManager = { getDb: () => db };
  const search = (query, options) => searchMemories(dbManager, query, options);
  const toolSchema = Type.Object({
    query: Type.String({ minLength: 1, maxLength: 1000 }),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 5 })),
  }, { additionalProperties: false });
  const makeTool = () => createScopedMemorySearchTool(toolSchema, search);
  const writesBefore = db.prepare("SELECT total_changes() AS count").get().count;

  // Fresh synthetic domain: alpha = terrarium/vivarium husbandry, beta = aquarium/succulent/desert care.
  // Queries and gold labels live only in this fixture; they are not reported in the final summary.
  const cases = [
    { id: "positive-1", cwd: alphaCwd, projectKey: alphaKey, query: "terrarium moss hydration", expectResults: true,
      scopedNote: alphaNotes[0], foreignNote: betaNotes[0], gold: alphaNotes[0], negative: false },
    { id: "positive-2", cwd: alphaCwd, projectKey: alphaKey, query: "springtail culture maintenance", expectResults: true,
      scopedNote: alphaNotes[1], foreignNote: betaNotes[0], gold: alphaNotes[1], negative: false },
    { id: "positive-3", cwd: alphaCwd, projectKey: alphaKey, query: "UVB lighting reptile vivarium", expectResults: true,
      scopedNote: alphaNotes[2], foreignNote: betaNotes[0], gold: alphaNotes[2], negative: false },
    { id: "positive-4", cwd: alphaCwd, projectKey: alphaKey, query: "cork bark substrate arboreal", expectResults: true,
      scopedNote: alphaNotes[3], foreignNote: betaNotes[0], gold: alphaNotes[3], negative: false },
    { id: "positive-5", cwd: alphaCwd, projectKey: alphaKey, query: "cross ventilation sealed terrarium", expectResults: true,
      scopedNote: alphaNotes[4], foreignNote: betaNotes[0], gold: alphaNotes[4], negative: false },
    { id: "decoy-foreign-workspace", cwd: betaCwd, projectKey: betaKey, query: "terrarium moss hydration", expectResults: false,
      scopedNote: alphaNotes[0], foreignNote: alphaNotes[0], gold: undefined, negative: false, foreignProject: true },
    { id: "negative-1", cwd: alphaCwd, projectKey: alphaKey, query: "xylophone nebula orchard", expectResults: false,
      scopedNote: "", foreignNote: "", gold: undefined, negative: true },
    { id: "negative-2", cwd: alphaCwd, projectKey: alphaKey, query: "quantum computing error correction", expectResults: false,
      scopedNote: "", foreignNote: "", gold: undefined, negative: true },
    { id: "negative-3", cwd: alphaCwd, projectKey: alphaKey, query: "vintage typewriter ribbon spool", expectResults: false,
      scopedNote: "", foreignNote: "", gold: undefined, negative: true },
  ];

  runtime = await pi.ModelRuntime.create({
    authPath: join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false,
  });
  const modelInfo = model("synthetic-hermes-holdout", "offline");
  runtime.registerProvider("synthetic-hermes-holdout", {
    api: "openai-completions", apiKey: "synthetic-only",
    streamSimple: providerStream(modelInfo),
    models: [{ ...modelInfo, type: "chat" }],
  });
  const selectedModel = runtime.getModel("synthetic-hermes-holdout", "offline");
  assert.ok(selectedModel);

  const settingsManagerA = pi.SettingsManager.create(alphaCwd, agentDir);
  const resourceLoaderA = new pi.DefaultResourceLoader({
    cwd: alphaCwd, agentDir, settingsManager: settingsManagerA, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  await resourceLoaderA.reload();
  const settingsManagerB = pi.SettingsManager.create(betaCwd, agentDir);
  const resourceLoaderB = new pi.DefaultResourceLoader({
    cwd: betaCwd, agentDir, settingsManager: settingsManagerB, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  await resourceLoaderB.reload();

  let positiveTotal = 0;
  let positiveFound = 0;
  let decoyTotal = 0;
  let decoyLeakage = 0;
  let negativeTotal = 0;
  let negativeAbstained = 0;
  let providerCallViolations = 0;

  for (const c of cases) {
    current.calls = [];
    current.query = c.query;
    current.scopedNote = c.scopedNote;
    current.foreignNote = c.foreignNote;
    current.expectResults = c.expectResults;

    const settingsManager = c.projectKey === alphaKey ? settingsManagerA : settingsManagerB;
    const resourceLoader = c.projectKey === alphaKey ? resourceLoaderA : resourceLoaderB;
    const created = await pi.createAgentSession({
      cwd: c.cwd,
      agentDir,
      modelRuntime: runtime,
      model: selectedModel,
      resourceLoader,
      sessionManager: pi.SessionManager.inMemory(),
      settingsManager,
      tools: ["memory_search"],
      customTools: [makeTool()],
    });
    const session = created.session;
    sessions.push(session);

    assert.deepEqual(session.getActiveToolNames(), ["memory_search"]);
    assert.deepEqual(session.getCallableToolNames(), ["memory_search"]);
    await session.prompt(`Search project memory for ${c.query}.`);

    if (current.calls.length !== 2) {
      providerCallViolations++;
    }

    const result = await makeTool().execute("memory-search-call", { query: c.query, limit: 5 }, undefined, undefined, { cwd: c.cwd });
    const texts = result.content.map((part) => part.text).join("\n");
    const containsGold = c.gold ? texts.includes(c.gold) : false;
    const containsForeignAlpha = c.foreignProject ? alphaNotes.some((note) => texts.includes(note)) : false;

    if (c.negative) {
      negativeTotal++;
      if (result.details.count === 0 && texts === "No scoped memories found.") negativeAbstained++;
    } else if (c.foreignProject) {
      decoyTotal++;
      if (result.details.count === 0 && !containsForeignAlpha) {
        // no leakage: foreign workspace query returns nothing from the other workspace
      } else {
        decoyLeakage++;
      }
    } else {
      positiveTotal++;
      if (containsGold) positiveFound++;
    }
  }

  const recallAt5 = positiveTotal === 0 ? 0 : positiveFound / positiveTotal;
  const leakageRate = decoyTotal === 0 ? 0 : decoyLeakage / decoyTotal;
  const abstentionRate = negativeTotal === 0 ? 0 : negativeAbstained / negativeTotal;

  // t.context is not used; assert aggregate acceptance thresholds directly.
  assert.equal(positiveTotal, 5, "five positive scoped-memory cases executed");
  assert.equal(recallAt5, 1.0, `recall@5 must be >= 0.75, got ${recallAt5}`);
  assert.equal(decoyTotal, 1, "one foreign-workspace decoy executed");
  assert.equal(leakageRate, 0, "zero cross-workspace leakage");
  assert.equal(negativeTotal, 3, "three negative queries executed");
  assert.equal(abstentionRate, 1.0, "correct abstention for every negative query");
  assert.equal(providerCallViolations, 0, "exactly the expected main-turn provider calls with no auxiliary calls");
  assert.equal(db.prepare("SELECT total_changes() AS count").get().count, writesBefore, "native search made no SQLite writes");
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM memories").get().count, 9, "synthetic fixture rows remain unchanged after seeding");
});
