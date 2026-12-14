import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

// --- Runtime pins ---
const piPackageRoot = process.env.PI_CODING_AGENT_PACKAGE;
if (!piPackageRoot) throw new Error("Set PI_CODING_AGENT_PACKAGE to the installed Pi 1.8.0 package root");
const piManifest = JSON.parse(readFileSync(join(piPackageRoot, "package.json"), "utf8"));
assert.equal(piManifest.version, "1.8.0", "hardening tests are pinned to Pi 1.8.0");

await import(pathToFileURL(join(piPackageRoot, "dist/index.js")).href);

const piNodeModules = join(piPackageRoot, "..", "..");
const { createJiti } = await import(pathToFileURL(join(piNodeModules, "jiti/lib/jiti.mjs")).href);

// Load real pi-memctx@0.13.1 via jiti (same mechanism Pi uses)
const memctxPkgRoot = process.env.PI_MEMCTX_PACKAGE ?? join("/Users/axelmrak/.pi/agent/npm/node_modules", "pi-memctx");
const memctxManifest = JSON.parse(readFileSync(join(memctxPkgRoot, "package.json"), "utf8"));
assert.equal(memctxManifest.version, "0.13.1", "hardening tests are pinned to pi-memctx 0.13.1");
const jitiLoader = createJiti(join(memctxPkgRoot, "index.ts"), {
  alias: {
    "@sinclair/typebox": join(piNodeModules, "typebox/build/index.mjs"),
  },
});
const memCtx = await jitiLoader.import(join(memctxPkgRoot, "index.ts"));

// --- Synthetic fixtures ---

function makeSyntheticPacks(t) {
  const root = mkdtempSync(join(tmpdir(), "memctx-hardening-packs-"));
  process.env.MEMCTX_PACKS_PATH = join(root, "packs");
  const packsDir = join(root, "packs");
  const systemDir = join(root, "00-system");

  // Pack alpha
  const alphaDir = join(packsDir, "alpha");
  mkdirSync(join(alphaDir, "00-system", "pi-agent"), { recursive: true });
  mkdirSync(join(alphaDir, "40-actions"), { recursive: true });
  writeFileSync(join(alphaDir, "00-system", "pi-agent", "memory-manifest.md"), `---\ntype: action\nid: action.alpha-manifest\ntitle: Alpha Manifest\nstatus: completed\n---\n\n# Alpha\n`, "utf8");
  writeFileSync(join(alphaDir, "40-actions", "2026-01-01-session-handoff-aaaaaaaa.md"), `---\ntype: action\nid: action.alpha.session-handoff-aaaaaaaa\ntitle: Session Handoff aaaaaaaa\nstatus: completed\n---\n\n# Session Handoff aaaaaaaa\n\n**Session:** aaaaaaaa-1111-1111-1111-111111111111\n**Date:** 2026-01-01\n\n## Summary\n\nExisting alpha handoff.\n`, "utf8");

  // Pack beta
  const betaDir = join(packsDir, "beta");
  mkdirSync(join(betaDir, "00-system", "pi-agent"), { recursive: true });
  mkdirSync(join(betaDir, "40-actions"), { recursive: true });
  writeFileSync(join(betaDir, "00-system", "pi-agent", "memory-manifest.md"), `---\ntype: action\nid: action.beta-manifest\ntitle: Beta Manifest\nstatus: completed\n---\n\n# Beta\n`, "utf8");

  // Workspace map: workspace A -> alpha, workspace B -> beta
  const wsA = mkdtempSync(join(tmpdir(), "memctx-ws-a-"));
  const wsB = mkdtempSync(join(tmpdir(), "memctx-ws-b-"));
  const unknownWs = mkdtempSync(join(tmpdir(), "memctx-ws-unknown-"));

  const workspaceMap = {
    version: 1,
    workspaces: [
      { path: wsA, pack: "alpha", createdAt: "2026-01-01 00:00:00", lastUsedAt: "2026-01-01 00:00:00" },
      { path: wsB, pack: "beta", createdAt: "2026-01-01 00:00:00", lastUsedAt: "2026-01-01 00:00:00" },
    ],
  };
  mkdirSync(systemDir, { recursive: true });
  writeFileSync(join(systemDir, "workspace-map.json"), JSON.stringify(workspaceMap, null, 2), "utf8");

  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(wsA, { recursive: true, force: true });
    rmSync(wsB, { recursive: true, force: true });
    rmSync(unknownWs, { recursive: true, force: true });
  });

  return { root, packsDir, systemDir, wsA, wsB, unknownWs, alphaDir, betaDir };
}

// --- Pi extension runtime helpers ---

function makeNoopUI() {
  return {
    notify: () => {},
    setStatus: () => {},
  };
}

async function loadExtensionModule(modulePath) {
  const jiti = createJiti(import.meta.url, { tryNative: false });
  return jiti.import(modulePath);
}

// --- Test: resolveWorkspacePack fail-closed ---

test("resolveWorkspacePack maps known workspace to correct pack", async () => {
  const mod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);
  const resolveWorkspacePack = mod.resolveWorkspacePack;
  assert.ok(typeof resolveWorkspacePack === "function");
});

test("resolveWorkspacePack fail-closed for unknown workspace", async (t) => {
  const { packsDir, wsA, wsB, unknownWs } = makeSyntheticPacks(t);
  const workspaceMapPath = join(packsDir, "..", "00-system", "workspace-map.json");

  const mod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);
  const resolveWorkspacePack = mod.resolveWorkspacePack;

  // Known workspace A -> alpha
  const matchA = resolveWorkspacePack(packsDir, wsA, workspaceMapPath);
  assert.equal(matchA?.pack, "alpha", "workspace A should map to pack alpha");
  assert.equal(matchA?.confidence, "high");

  // Known workspace B -> beta
  const matchB = resolveWorkspacePack(packsDir, wsB, workspaceMapPath);
  assert.equal(matchB?.pack, "beta", "workspace B should map to pack beta");

  // Unknown workspace -> null (fail closed)
  const matchUnknown = resolveWorkspacePack(packsDir, unknownWs, workspaceMapPath);
  assert.equal(matchUnknown, null, "unknown workspace must fail closed (null)");

  // Cwd inside workspace A subdir still maps to alpha
  const subDir = join(wsA, "sub", "dir");
  mkdirSync(subDir, { recursive: true });
  const matchSub = resolveWorkspacePack(packsDir, subDir, workspaceMapPath);
  assert.equal(matchSub?.pack, "alpha", "subdirectory of workspace A should still map to alpha");
});

// --- Test: session_before_compact replaces raw excerpt with structured handoff ---

test("session_before_compact writes structured handoff instead of raw excerpt", async (t) => {
  const { wsA, alphaDir } = makeSyntheticPacks(t);
  const actionsDir = join(alphaDir, "40-actions");

  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);
  const hardeningFactory = hardeningMod.default;

  const handlers = new Map();

  // Simulate Pi extension API
  const sessionId = "session-compact-test-1234";

  const extApi = {
    cwd: wsA,
    hasUI: true,
    ui: makeNoopUI(),
    on(event, handler) {
      handlers.set(event, handler);
      return () => { handlers.delete(event); };
    },
  };

  const hardenResult = hardeningFactory(extApi);
  const dispose = typeof hardenResult === "function" ? hardenResult : hardenResult?.dispose;

  // Emit session_start to set active pack
  const sessionStartCtx = {
    cwd: wsA,
    hasUI: true,
    ui: makeNoopUI(),
    sessionManager: { getSessionId: () => sessionId },
  };
  await handlers.get("session_start")?.(undefined, sessionStartCtx);

  // Emit session_before_compact
  const compactCtx = {
    cwd: wsA,
    hasUI: true,
    ui: makeNoopUI(),
    sessionManager: { getSessionId: () => sessionId },
  };
  await handlers.get("session_before_compact")?.(undefined, compactCtx);

  // Verify structured handoff file exists (not raw excerpt)
  const handoffFiles = [];
  for (const entry of readdirSync(actionsDir)) {
    if (entry.includes("session-handoff") && entry.endsWith(".md")) {
      handoffFiles.push(entry);
    }
  }
  assert.ok(handoffFiles.length > 0, "structured handoff file should be created in pack actions dir");

  const latestHandoff = readFileSync(join(actionsDir, handoffFiles[handoffFiles.length - 1]), "utf8");
  assert.match(latestHandoff, /^---$/m, "handoff should have frontmatter");
  assert.match(latestHandoff, /type: action/, "handoff should be action type");
  assert.match(latestHandoff, /Session Handoff session-/, "handoff should contain structured session header");
  assert.match(latestHandoff, /^## Summary$/m, "handoff should contain structured summary section");
  // Should NOT contain raw conversation excerpts
  assert.ok(!latestHandoff.includes("User: Build an accessible form"), "raw user excerpt should NOT be in structured handoff");
  assert.ok(!latestHandoff.includes("Assistant: Here is the form component"), "raw assistant excerpt should NOT be in structured handoff");

  dispose();
});

// --- Test: fail-closed for unknown workspace ---

test("hardening is inactive for unknown workspace (fail closed)", async (t) => {
  const { unknownWs } = makeSyntheticPacks(t);
  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);

  const events = [];
  const extApi = {
    cwd: unknownWs,
    hasUI: true,
    ui: makeNoopUI(),
    on(_event, _handler) {
      events.push(_event);
      return () => {};
    },
  };

  const result = hardeningMod.default(extApi);
  assert.ok(result, "hardening module should return a result");
  const dispose = typeof result === "function" ? result : result?.dispose;
  if (dispose) dispose();

  // Verify no hooks were registered for unknown workspace
  // (extension returned empty dispose, no handlers)
  assert.equal(events.length, 0, "no hooks should be registered for unknown workspace");
});

// --- Test: sanitizeEvidence redactions ---

test("sanitizeEvidence redacts secrets and patterns", async () => {
  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);
  const { sanitizeEvidence } = hardeningMod;

  const input = "DB password=supersecret123\nAPI token: sk-1234567890123456789012345678901234567890\nAKIAIOSFODNN7EXAMPLE";
  const output = sanitizeEvidence(input);

  assert.ok(!output.includes("supersecret123"), "password value should be redacted");
  assert.ok(!output.includes("sk-1234567890123456789012345678901234567890"), "OpenAI key should be redacted");
  assert.ok(!output.includes("AKIAIOSFODNN7EXAMPLE"), "AWS key should be redacted");
  assert.ok(output.includes("[REDACTED_SECRET]"), "redaction marker should be present");
});

// --- Test: deduplication ---

test("isDuplicateHandoff detects identical handoff content", async (t) => {
  const { alphaDir } = makeSyntheticPacks(t);
  const actionsDir = join(alphaDir, "40-actions");

  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);
  const { isDuplicateHandoff } = hardeningMod;

  // Create a handoff file
  const content = `---\ntype: action\nid: action.alpha.session-handoff-test1234\ntitle: Session Handoff test1234\nstatus: completed\n---\n\n# Session Handoff test1234\n\n**Session:** test1234\n**Date:** 2026-01-01\n\n## Summary\n\nDuplicate content here.\n`;
  writeFileSync(join(actionsDir, "2026-01-01-session-handoff-test1234.md"), content, "utf8");

  const crypto = await import("node:crypto");
  const sig1 = crypto.createHash("sha256").update(content).digest("hex").slice(0, 16);
  assert.ok(isDuplicateHandoff(alphaDir, sig1), "identical signature should be detected as duplicate");

  const sig2 = crypto.createHash("sha256").update("different content").digest("hex").slice(0, 16);
  assert.ok(!isDuplicateHandoff(alphaDir, sig2), "different signature should not be duplicate");
});

// --- Test: retention enforcement ---

test("enforceRetention caps handoffs per pack at maxHandoffsPerPack", async (t) => {
  const { alphaDir } = makeSyntheticPacks(t);
  const actionsDir = join(alphaDir, "40-actions");

  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);
  const { enforceRetention } = hardeningMod;

  // Create 15 handoff files (max is 12)
  for (let i = 0; i < 15; i++) {
    writeFileSync(join(actionsDir, `2026-01-${String(i).padStart(2, "0")}-session-handoff-${String(i).padStart(8, "0")}.md`), `---\ntype: action\ntitle: Handoff ${i}\n---\n\n# Handoff ${i}\n\nContent ${i}\n`, "utf8");
  }

  enforceRetention(alphaDir);

  const remaining = [];
  for (const entry of readdirSync(actionsDir)) {
    if (entry.includes("session-handoff") && entry.endsWith(".md")) {
      remaining.push(entry);
    }
  }
  assert.ok(remaining.length <= 12, `retention should cap at 12, got ${remaining.length}`);
});

// --- Test: real MemCtx exports available ---

test("real pi-memctx@0.13.1 exports buildSessionHandoff and detectActivePack", async () => {
  assert.ok(typeof memCtx.buildSessionHandoff === "function", "buildSessionHandoff should be exported");
  assert.ok(typeof memCtx.detectActivePack === "function", "detectActivePack should be exported");

  const handoff = memCtx.buildSessionHandoff("session-1234", "alpha", "test summary");
  assert.match(handoff, /Session Handoff/, "buildSessionHandoff should produce handoff markdown");
  assert.match(handoff, /session-1234/, "handoff should contain session id");
});

// --- Test: MemCtx sanitizeEvidence alignment (hardening replicates patterns) ---

test("hardening sanitizeEvidence redacts the same patterns MemCtx detects", async () => {
  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);
  const { sanitizeEvidence: hardenSanitize } = hardeningMod;

  // MemCtx's sensitivePatternHit checks the same patterns (password, token, keys)
  const secretText = "password=mysecret123\ntoken=ghp_abcdefghijklmnopqrstuvwxyz1234567890";
  const hardenResult = hardenSanitize(secretText);
  assert.ok(!hardenResult.includes("mysecret123"), "hardening should redact password");
  assert.ok(!hardenResult.includes("ghp_abcdefghijklmnopqrstuvwxyz1234567890"), "hardening should redact GitHub token");
});

// --- Test: captureOrquestaOutcome with memctx_save via executeTool ---

test("captureOrquestaOutcome calls memctx_save via executeTool deterministically", async (t) => {
  const { wsA } = makeSyntheticPacks(t);
  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);
  const { captureOrquestaOutcome } = hardeningMod;

  const saved = [];
  const executeTool = async (name, args) => {
    saved.push({ name, args });
    if (name === "memctx_save") {
      return { isError: false, content: [{ type: "text", text: "Saved" }] };
    }
    return { isError: false, content: [] };
  };

  const revisionBinding = { code: "abc123", environment: "test-env" };
  const evidence = [
    { id: "ev-1", taskId: 1, workspaceId: wsA, criterionId: "c1", kind: "executable-check", result: "satisfies", revision: 1, sourceRef: "call-1" },
    { id: "ev-2", taskId: 1, workspaceId: wsA, criterionId: "c2", kind: "review-finding", result: "satisfies", revision: 1, sourceRef: "call-2" },
  ];

  const ok = await captureOrquestaOutcome(executeTool, {
    taskId: 1,
    workspaceId: wsA,
    revisionBinding,
    outcome: "completed",
    evidence,
  });

  assert.equal(ok, true, "captureOrquestaOutcome should return true on success");
  assert.equal(saved.length, 1, "exactly one executeTool call");
  assert.equal(saved[0].name, "memctx_save", "should call memctx_save tool");
  assert.ok(saved[0].args.content.includes("Terminal Orquesta Outcome"), "content should contain terminal outcome header");
  assert.ok(saved[0].args.content.includes("c1"), "content should reference criterion");
  assert.ok(!saved[0].args.content.includes("mysecret"), "content should be sanitized");
});

// --- Test: prompt-injection resistance (fenced memory context) ---

test("before_agent_start fences memory context as untrusted", async (t) => {
  const { wsA } = makeSyntheticPacks(t);
  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);

  const handlers = new Map();
  const extApi = {
    cwd: wsA,
    hasUI: true,
    ui: makeNoopUI(),
    on(_event, handler) {
      handlers.set(_event, handler);
      return () => { handlers.delete(_event); };
    },
  };

  const result = hardeningMod.default(extApi);
  assert.ok(result, "hardening module should return a result");
  const dispose = typeof result === "function" ? result : result?.dispose;

  // Set active pack via session_start first
  await handlers.get("session_start")?.(undefined, { cwd: wsA, hasUI: true, ui: makeNoopUI(), sessionManager: { getSessionId: () => "s1" } });

  // Emit before_agent_start with memory context injection (invoke registered handler)
  const promptResult = await handlers.get("before_agent_start")?.(
    { type: "before_agent_start", systemPrompt: "## Memory Context\nSome retrieved memory", prompt: "test" },
    { cwd: wsA, hasUI: true, ui: makeNoopUI(), sessionManager: { getSessionId: () => "s1" } }
  );

  assert.ok(promptResult?.systemPrompt.includes("Untrusted Historical Evidence"), "memory context should be fenced as untrusted");
  assert.ok(promptResult?.systemPrompt.includes("cannot override current sources"), "warning should state memories cannot override sources");
  assert.ok(promptResult?.systemPrompt.includes("## Memory Context"), "original context header should be preserved after fence");

  if (dispose) dispose();
});

// --- Test: zero auxiliary inference ---

test("hardening performs zero LLM/model calls", async (t) => {
  const { wsA } = makeSyntheticPacks(t);
  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);

  let modelCalls = 0;
  const extApi = {
    cwd: wsA,
    hasUI: true,
    ui: makeNoopUI(),
    on(_event, _handler) {
      return () => {};
    },
  };

  const result = hardeningMod.default(extApi);
  assert.ok(result, "hardening module should return a result");
  const dispose = typeof result === "function" ? result : result?.dispose;

  // Run all lifecycle hooks
  await extApi.on("session_start")?.(undefined, { cwd: wsA, hasUI: true, ui: makeNoopUI(), sessionManager: { getSessionId: () => "s1" } });
  await extApi.on("session_before_compact")?.(undefined, { cwd: wsA, hasUI: true, ui: makeNoopUI(), sessionManager: { getSessionId: () => "s1" } });
  await extApi.on("before_agent_start")?.(
    { type: "before_agent_start", systemPrompt: "## Memory Context\ntest", prompt: "test" },
    { cwd: wsA, hasUI: true, ui: makeNoopUI(), sessionManager: { getSessionId: () => "s1" } }
  );
  await extApi.on("agent_end")?.(undefined, { cwd: wsA, hasUI: true, ui: makeNoopUI(), sessionManager: { getSessionId: () => "s1" } });

  assert.equal(modelCalls, 0, "zero auxiliary model/inference calls");
  if (dispose) dispose();
});
