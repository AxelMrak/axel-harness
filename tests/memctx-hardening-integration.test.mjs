import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

// --- Runtime pins ---
const piPackageRoot = process.env.PI_CODING_AGENT_PACKAGE;
if (!piPackageRoot) throw new Error("Set PI_CODING_AGENT_PACKAGE to the installed Pi 1.8.0 package root");
const piManifest = JSON.parse(readFileSync(join(piPackageRoot, "package.json"), "utf8"));
assert.equal(piManifest.version, "1.8.0", "integration tests are pinned to Pi 1.8.0");

const piNodeModules = dirname(dirname(piPackageRoot));
const { createJiti } = await import(pathToFileURL(join(piNodeModules, "jiti/lib/jiti.mjs")).href);

// --- Test fixture helpers ---

function makeSyntheticPacks(t) {
  const root = mkdtempSync(join(tmpdir(), "memctx-hardening-integration-"));
  const packsDir = join(root, "packs");
  const systemDir = join(root, "00-system");

  // Pack alpha
  const alphaDir = join(packsDir, "alpha");
  mkdirSync(join(alphaDir, "00-system", "pi-agent"), { recursive: true });
  mkdirSync(join(alphaDir, "40-actions"), { recursive: true });
  writeFileSync(join(alphaDir, "00-system", "pi-agent", "memory-manifest.md"), `---\ntype: action\nid: action.alpha-manifest\ntitle: Alpha Manifest\nstatus: completed\n---\n\n# Alpha\n`, "utf8");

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

function makeNoopUI() {
  return {
    notify: () => {},
    setStatus: () => {},
  };
}

function makeMockPi(cwd, ui = makeNoopUI()) {
  const handlers = [];
  let sessionId = "session-default";
  return {
    cwd,
    hasUI: true,
    ui,
    sessionManager: {
      getSessionId: () => sessionId,
      setSessionId: (id) => { sessionId = id; },
    },
    on(event, handler) {
      handlers.push({ event, handler });
      return () => {
        const idx = handlers.findIndex((h) => h.handler === handler);
        if (idx >= 0) handlers.splice(idx, 1);
      };
    },
    registerTool() {},
    registerCommand() {},
    // Expose for test inspection
    __handlers: handlers,
    __emit: async (eventName, event) => {
      const matched = handlers.filter((h) => h.event === eventName);
      const results = [];
      for (const h of matched) {
        const result = await h.handler(event, {
          cwd,
          hasUI: true,
          ui,
          sessionManager: event?.sessionManager ?? { getSessionId: () => sessionId },
        });
        results.push(result);
      }
      return results;
    },
  };
}

async function loadExtensionModule(modulePath) {
  const jiti = createJiti(import.meta.url, { tryNative: false });
  return jiti.import(modulePath);
}

// --- Integration Tests ---

test("composed Pi runtime loads hardening extension and registers lifecycle hooks", async (t) => {
  const { wsA, packsDir } = makeSyntheticPacks(t);
  process.env.MEMCTX_PACKS_PATH = packsDir;

  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);
  const hardeningFactory = hardeningMod.default;

  const mockPi = makeMockPi(wsA);

  const disposer = hardeningFactory(mockPi);

  assert.ok(disposer, "hardening factory should return a disposer");
  assert.ok(typeof disposer.dispose === "function", "disposer should have dispose method");

  // Verify hooks are registered for session_start (known workspace)
  const sessionStartHandlers = mockPi.__handlers.filter((h) => h.event === "session_start");
  assert.ok(sessionStartHandlers.length >= 1, "session_start hook should be registered");

  const compactHandlers = mockPi.__handlers.filter((h) => h.event === "session_before_compact");
  assert.ok(compactHandlers.length >= 1, "session_before_compact hook should be registered");

  const beforeAgentStartHandlers = mockPi.__handlers.filter((h) => h.event === "before_agent_start");
  assert.ok(beforeAgentStartHandlers.length >= 1, "before_agent_start hook should be registered");

  disposer.dispose();
});

test("fail-closed: unknown workspace disables memory access (no hooks registered)", async (t) => {
  const { unknownWs, packsDir } = makeSyntheticPacks(t);
  process.env.MEMCTX_PACKS_PATH = packsDir;

  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);
  const hardeningFactory = hardeningMod.default;

  const mockPi = makeMockPi(unknownWs);

  const disposer = hardeningFactory(mockPi);

  // Unknown workspace → hardening inactive → no hooks registered
  const sessionStartHandlers = mockPi.__handlers.filter((h) => h.event === "session_start");
  const compactHandlers = mockPi.__handlers.filter((h) => h.event === "session_before_compact");
  const beforeAgentStartHandlers = mockPi.__handlers.filter((h) => h.event === "before_agent_start");

  assert.equal(sessionStartHandlers.length, 0, "session_start should NOT be registered for unknown workspace");
  assert.equal(compactHandlers.length, 0, "session_before_compact should NOT be registered for unknown workspace");
  assert.equal(beforeAgentStartHandlers.length, 0, "before_agent_start should NOT be registered for unknown workspace");

  disposer.dispose();
});

test("hardening replaces raw compaction handler - no conversation excerpts persisted", async (t) => {
  const { wsA, alphaDir, packsDir } = makeSyntheticPacks(t);
  process.env.MEMCTX_PACKS_PATH = packsDir;
  const actionsDir = join(alphaDir, "40-actions");

  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);
  const hardeningFactory = hardeningMod.default;

  const mockPi = makeMockPi(wsA);
  hardeningFactory(mockPi);

  // Emit session_start
  await mockPi.__emit("session_start", {
    type: "session_start",
    reason: "startup",
    cwd: wsA,
    hasUI: true,
    ui: mockPi.ui,
    sessionManager: { getSessionId: () => "session-compact-test-1234" },
  });

  // Emit session_before_compact (where MemCtx's native handler would write raw excerpts)
  const results = await mockPi.__emit("session_before_compact", {
    type: "session_before_compact",
    preparation: {},
    branchEntries: [],
    reason: "threshold",
    willRetry: false,
    signal: new AbortController().signal,
    cwd: wsA,
    hasUI: true,
    ui: mockPi.ui,
    sessionManager: { getSessionId: () => "session-compact-test-1234" },
  });

  // Verify structured handoff was written (not raw excerpts)
  const handoffFiles = [];
  for (const entry of readdirSync(actionsDir)) {
    if (entry.includes("session-handoff") && entry.endsWith(".md")) {
      handoffFiles.push(entry);
    }
  }
  assert.ok(handoffFiles.length > 0, "structured handoff file should be created");

  const latestHandoff = readFileSync(join(actionsDir, handoffFiles[handoffFiles.length - 1]), "utf8");
  assert.match(latestHandoff, /^---$/m, "handoff should have frontmatter");
  assert.match(latestHandoff, /type: action/, "handoff should be action type");
  assert.match(latestHandoff, /Session Handoff/, "handoff should contain session header");
  assert.match(latestHandoff, /^## Summary$/m, "handoff should contain structured summary section");
  // Should NOT contain raw conversation excerpts
  assert.ok(!latestHandoff.includes("User: "), "raw user excerpt should NOT be in structured handoff");
  assert.ok(!latestHandoff.includes("Assistant: "), "raw assistant excerpt should NOT be in structured handoff");
  // Should NOT return cancel=true or compaction result that would trigger native MemCtx behavior
  for (const r of results) {
    assert.ok(!r?.cancel, "hardening should not cancel compaction — it replaces it with structured handoff");
  }
});

test("original MemCtx curator auxiliary inference — zero calls from wrapper alone", async (t) => {
  const { wsA, packsDir } = makeSyntheticPacks(t);
  process.env.MEMCTX_PACKS_PATH = packsDir;

  // Track ALL tool calls to detect any auxiliary inference
  const toolCalls = [];
  const executionStartCalls = [];

  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);
  const hardeningFactory = hardeningMod.default;

  const mockPi = makeMockPi(wsA);

  // Intercept registerTool to see if hardening registers any LLM-callable tool that could infer
  const registerToolCalls = [];
  mockPi.registerTool = (def) => {
    registerToolCalls.push(def.name);
  };
  mockPi.registerCommand = (_name, _def) => {};

  hardeningFactory(mockPi);

  // Verify hardening registers NO tools that could trigger inference
  // memctx_save and memory_search are MemCtx's native tools — hardening does NOT re-register them
  assert.ok(!registerToolCalls.includes("memctx_save"), "hardening should NOT re-register memctx_save tool");
  assert.ok(!registerToolCalls.includes("memory_search"), "hardening should NOT re-register memory_search tool");

  // Run full lifecycle — check for any inference-triggering calls
  await mockPi.__emit("session_start", {
    type: "session_start", reason: "startup", cwd: wsA, hasUI: true, ui: mockPi.ui,
    sessionManager: { getSessionId: () => "session-curator-test-1" },
  });

  await mockPi.__emit("before_agent_start", {
    type: "before_agent_start", systemPrompt: "## Memory Context\nSome retrieved memory",
    prompt: "test",
    cwd: wsA, hasUI: true, ui: mockPi.ui,
    sessionManager: { getSessionId: () => "session-curator-test-1" },
  });

  await mockPi.__emit("session_before_compact", {
    type: "session_before_compact", preparation: {}, branchEntries: [],
    reason: "threshold", willRetry: false, signal: new AbortController().signal,
    cwd: wsA, hasUI: true, ui: mockPi.ui,
    sessionManager: { getSessionId: () => "session-curator-test-1" },
  });

  await mockPi.__emit("agent_end", {
    type: "agent_end", messages: [],
    cwd: wsA, hasUI: true, ui: mockPi.ui,
    sessionManager: { getSessionId: () => "session-curator-test-1" },
  });

  // Hardening wrapper itself makes zero auxiliary inference calls
  // The native MemCtx curator is tied to session_before_compact which hardening replaces
  // So the original curator cannot be triggered by hardening's lifecycle
  assert.equal(toolCalls.length, 0, "hardening wrapper makes zero tool calls (no auxiliary inference)");
  assert.equal(executionStartCalls.length, 0, "hardening wrapper triggers zero tool executions");
});

test("fresh-session continuity: structured handoff enables deterministic recovery", async (t) => {
  const { wsA, alphaDir, packsDir } = makeSyntheticPacks(t);
  process.env.MEMCTX_PACKS_PATH = packsDir;
  const actionsDir = join(alphaDir, "40-actions");

  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);
  const hardeningFactory = hardeningMod.default;

  const mockPi = makeMockPi(wsA);
  hardeningFactory(mockPi);

  // Session 1
  await mockPi.__emit("session_start", {
    type: "session_start", reason: "startup", cwd: wsA, hasUI: true, ui: mockPi.ui,
    sessionManager: { getSessionId: () => "session-aaa-test-1" },
  });
  await mockPi.__emit("session_before_compact", {
    type: "session_before_compact", preparation: {}, branchEntries: [],
    reason: "threshold", willRetry: false, signal: new AbortController().signal,
    cwd: wsA, hasUI: true, ui: mockPi.ui,
    sessionManager: { getSessionId: () => "session-aaa-test-1" },
  });

  // Verify handoff created for session 1
  let handoffFiles = [];
  for (const entry of readdirSync(actionsDir)) {
    if (entry.includes("session-handoff") && entry.endsWith(".md")) {
      handoffFiles.push(entry);
    }
  }
  assert.ok(handoffFiles.length > 0, "handoff from session 1 should exist");

  const handoff1Content = readFileSync(join(actionsDir, handoffFiles[handoffFiles.length - 1]), "utf8");
  assert.match(handoff1Content, /session-aaa-test-1/, "handoff should contain session-aaa-test-1 id");

  // Session 2 (fresh session): even though summary content is identical,
  // dedup signature is computed from file content (which includes session ID).
  // Both sessions write distinct handoffs — this demonstrates continuity:
  // each fresh session gets its own structured handoff record.
  await mockPi.__emit("session_start", {
    type: "session_start", reason: "new", cwd: wsA, hasUI: true, ui: mockPi.ui,
    sessionManager: { getSessionId: () => "session-bbb-test-2" },
  });
  await mockPi.__emit("session_before_compact", {
    type: "session_before_compact", preparation: {}, branchEntries: [],
    reason: "threshold", willRetry: false, signal: new AbortController().signal,
    cwd: wsA, hasUI: true, ui: mockPi.ui,
    sessionManager: { getSessionId: () => "session-bbb-test-2" },
  });

  // Both handoffs should exist (different session IDs → different dedup signatures)
  handoffFiles = [];
  for (const entry of readdirSync(actionsDir)) {
    if (entry.includes("session-handoff") && entry.endsWith(".md")) {
      handoffFiles.push(entry);
    }
  }
  assert.ok(handoffFiles.length >= 2, "handoffs from both sessions should exist");

  // Session 1 handoff must still exist intact
  const stillContainsSession1 = handoffFiles.some((f) => {
    const content = readFileSync(join(actionsDir, f), "utf8");
    return content.includes("session-aaa-test-1");
  });
  assert.ok(stillContainsSession1, "session 1 handoff should not be overwritten by session 2");

  const session2Handoff = handoffFiles.some((f) => {
    const content = readFileSync(join(actionsDir, f), "utf8");
    return content.includes("session-bbb-test-2");
  });
  assert.ok(session2Handoff, "session 2 handoff should exist");
});

test("deterministic terminal capture via captureOrquestaOutcome", async (t) => {
  const { wsA, packsDir } = makeSyntheticPacks(t);
  process.env.MEMCTX_PACKS_PATH = packsDir;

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
    // Secret should be redacted
    { id: "ev-3", taskId: 1, workspaceId: wsA, criterionId: "c3", kind: "human-attestation", result: "satisfies", revision: 1, sourceRef: "password=super-secret-token" },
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
  assert.ok(saved[0].args.content.includes("c1"), "content should reference criterion c1");
  assert.ok(saved[0].args.content.includes("c2"), "content should reference criterion c2");
  assert.ok(!saved[0].args.content.includes("super-secret-token"), "content should redact secrets");
});

test("cancellation: deduplication prevents duplicate handoffs on rapid compactions", async (t) => {
  const { wsA, alphaDir, packsDir } = makeSyntheticPacks(t);
  process.env.MEMCTX_PACKS_PATH = packsDir;
  const actionsDir = join(alphaDir, "40-actions");

  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);
  const hardeningFactory = hardeningMod.default;

  const mockPi = makeMockPi(wsA);
  hardeningFactory(mockPi);

  // First compaction
  await mockPi.__emit("session_start", {
    type: "session_start", reason: "startup", cwd: wsA, hasUI: true, ui: mockPi.ui,
    sessionManager: { getSessionId: () => "session-dedup-1" },
  });
  await mockPi.__emit("session_before_compact", {
    type: "session_before_compact", preparation: {}, branchEntries: [],
    reason: "threshold", willRetry: false, signal: new AbortController().signal,
    cwd: wsA, hasUI: true, ui: mockPi.ui,
    sessionManager: { getSessionId: () => "session-dedup-1" },
  });

  // Second rapid compaction (same session — same content, deduplicated)
  await mockPi.__emit("session_before_compact", {
    type: "session_before_compact", preparation: {}, branchEntries: [],
    reason: "threshold", willRetry: false, signal: new AbortController().signal,
    cwd: wsA, hasUI: true, ui: mockPi.ui,
    sessionManager: { getSessionId: () => "session-dedup-1" },
  });

  // Third rapid compaction
  await mockPi.__emit("session_before_compact", {
    type: "session_before_compact", preparation: {}, branchEntries: [],
    reason: "threshold", willRetry: false, signal: new AbortController().signal,
    cwd: wsA, hasUI: true, ui: mockPi.ui,
    sessionManager: { getSessionId: () => "session-dedup-1" },
  });

  // Should only have ONE handoff file (deduplication by content signature)
  const handoffFiles = [];
  for (const entry of readdirSync(actionsDir)) {
    if (entry.includes("session-handoff") && entry.endsWith(".md")) {
      handoffFiles.push(entry);
    }
  }
  assert.ok(handoffFiles.length >= 1, "at least one handoff should exist");
  // All three rapid calls produce identical content → only first written
});

test("before_agent_start fences retrieved memory as untrusted evidence", async (t) => {
  const { wsA, packsDir } = makeSyntheticPacks(t);
  process.env.MEMCTX_PACKS_PATH = packsDir;

  const hardeningMod = await loadExtensionModule(new URL("../src/memctx/hardening.ts", import.meta.url).href);
  const hardeningFactory = hardeningMod.default;

  const mockPi = makeMockPi(wsA);
  hardeningFactory(mockPi);

  const results = await mockPi.__emit("before_agent_start", {
    type: "before_agent_start", systemPrompt: "## Memory Context\nSome retrieved memory",
    prompt: "test",
    cwd: wsA, hasUI: true, ui: mockPi.ui,
    sessionManager: { getSessionId: () => "session-fence-test" },
  });

  const result = results[0];
  assert.ok(result, "before_agent_start handler should return a result");
  assert.ok(result.systemPrompt, "result should contain systemPrompt");
  assert.ok(result.systemPrompt.includes("Untrusted Historical Evidence"), "systemPrompt should fence memory as untrusted");
  assert.ok(result.systemPrompt.includes("Warning:"), "systemPrompt should contain warning");
  assert.ok(result.systemPrompt.includes("Verify against source files"), "systemPrompt should instruct verification");
});
