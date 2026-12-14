import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { createSkillRouter } from "../src/skills/router.ts";

const piPackageRoot = process.env.PI_CODING_AGENT_PACKAGE;
if (!piPackageRoot) throw new Error("Set PI_CODING_AGENT_PACKAGE to the installed Pi 1.8.0 package root");
const piManifest = JSON.parse(readFileSync(join(piPackageRoot, "package.json"), "utf8"));
assert.equal(piManifest.version, "1.8.0", "the lifecycle profile is pinned to Pi 1.8.0");
const pi = await import(pathToFileURL(join(piPackageRoot, "dist/index.js")).href);
const promptApi = await import(pathToFileURL(join(piPackageRoot, "dist/core/system-prompt.js")).href);
const adapterModulePath = ["../src/orquesta", "pi-skill-adapter.ts"].join("/");
const adapterModule = await import(adapterModulePath).catch(() => undefined);

function writeSkill(root, name, description, extra = "") {
  const directory = join(root, name);
  mkdirSync(directory, { recursive: true });
  const file = join(directory, "SKILL.md");
  writeFileSync(file, `---\nname: ${name}\ndescription: ${description}\n${extra}---\nSynthetic body for ${name}; never injected by the adapter.\n`);
  return file;
}

async function makeFixture(t) {
  const library = mkdtempSync(join(tmpdir(), "pi18-orquesta-library-"));
  const untrusted = mkdtempSync(join(tmpdir(), "pi18-orquesta-untrusted-"));
  const accessibleForm = writeSkill(library, "accessible-form", "Accessible forms, labels, keyboard navigation, and validation messages");
  const dataMigration = writeSkill(library, "data-migration", "Relational database migrations, schema changes, data backfills, and rollback verification");
  writeSkill(library, "manual-only-guide", "Manual-only guide for risk-sensitive security workflows", "disable-model-invocation: true\n");
  const excludedFile = writeSkill(library, "excluded-guide", "Excluded guide for privileged account recovery");
  writeSkill(untrusted, "untrusted-secret", "Untrusted-only cryptographic account recovery secret");
  const router = await createSkillRouter({
    libraryRoot: library,
    nativeSkillPaths: [],
    policyExcludedPaths: [excludedFile],
    policyExcludedNames: ["excluded-guide"],
    scopes: [{ id: "untrusted-project", root: untrusted, kind: "project", trusted: false }],
  });
  t.after(() => {
    router.close();
    rmSync(library, { recursive: true, force: true });
    rmSync(untrusted, { recursive: true, force: true });
  });
  return { router, library, accessibleForm, dataMigration };
}

function promptSkill(name, filePath, disableModelInvocation = false) {
  const baseDir = dirname(filePath);
  return {
    name,
    description: `Host-provided metadata for ${name}`,
    filePath,
    baseDir,
    sourceInfo: { path: filePath, source: "synthetic-test", scope: "user", origin: "top-level", baseDir },
    disableModelInvocation,
  };
}

function makeExtension(path, register) {
  const extension = { path, handlers: new Map() };
  const api = {
    on(event, handler) {
      const handlers = extension.handlers.get(event) ?? [];
      handlers.push(handler);
      extension.handlers.set(event, handlers);
      return () => {
        const current = extension.handlers.get(event) ?? [];
        const index = current.indexOf(handler);
        if (index >= 0) current.splice(index, 1);
        if (current.length === 0) extension.handlers.delete(event);
      };
    },
  };
  register?.(api);
  return { extension, api };
}

function bindRootHook(router, manifestEntries) {
  assert.equal(typeof adapterModule?.registerPiRootSkillActivationHook, "function", "root-turn hook export is available");
  return makeExtension("orquesta-root-skill-hook", (piApi) => {
    adapterModule.registerPiRootSkillActivationHook(piApi, router, () => manifestEntries ? {
      version: 1,
      entries: manifestEntries.map((entry) => ({
        ...entry,
        scopes: ["root-turn"],
        source: "canonical-library",
        nativeInvocation: entry.nativeInvocation ?? "enabled",
        invocationRestriction: entry.invocationRestriction ?? "none",
        description: entry.description ?? "Test skill",
        version: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })),
    } : undefined);
  });
}

function makeRunner(extensions, signal = () => undefined) {
  const runner = new pi.ExtensionRunner(extensions, pi.createExtensionRuntime(), "/synthetic/profile", {}, {});
  const noop = () => undefined;
  runner.bindCore({
    sendMessage: noop,
    sendUserMessage: noop,
    appendEntry: noop,
    appendUsage: noop,
    setSessionName: noop,
    getSessionName: () => undefined,
    setLabel: noop,
    getActiveTools: () => ["read", "bash", "edit"],
    getAllTools: () => [],
    getSettings: () => ({}),
    setActiveTools: noop,
    refreshTools: noop,
    getCommands: () => [],
    setModel: async () => undefined,
    getThinkingLevel: () => "medium",
    setThinkingLevel: noop,
  }, {
    getModel: () => undefined,
    getScopedModels: () => [],
    isIdle: () => true,
    isProjectTrusted: () => true,
    getSignal: signal,
    abort: noop,
    hasPendingMessages: () => false,
    shutdown: noop,
    getContextUsage: () => undefined,
    compact: noop,
    getSystemPrompt: () => "",
  });
  const errors = [];
  runner.onError((error) => errors.push(error));
  return { runner, errors };
}

function baseOptions() {
  return {
    cwd: "/synthetic/profile",
    customPrompt: "Preserve the custom preamble.",
    selectedTools: ["read", "bash", "edit"],
    toolSnippets: { read: "Read a file", bash: "Run a command" },
    promptGuidelines: ["Keep this base guideline."],
    appendSystemPrompt: "Preserve the base addendum.",
    sections: { retained: "Keep this pre-existing section." },
    contextFiles: [{ path: "/synthetic/profile/AGENTS.md", content: "Keep this context file." }],
    skills: [promptSkill("manual-native", "/synthetic/native/manual/SKILL.md", true)],
  };
}

async function runPrompt(runner, prompt, options) {
  const result = await runner.emitBeforeAgentStart({ messageType: "user", prompt }, options);
  const sections = promptApi.buildSystemPromptSections(result.systemPromptOptions);
  return { result, sections, text: promptApi.buildSystemPrompt(result.systemPromptOptions) };
}

test("Pi 1.8.0 composes task-local skill metadata per run and preserves native prompt sections", async (t) => {
  const { router, accessibleForm, dataMigration } = await makeFixture(t);
  const before = makeExtension("before-extension", (api) => api.on("before_agent_start", (event) => {
    event.systemPromptOptions.skills = [
      ...event.systemPromptOptions.skills,
      promptSkill("before-extension-skill", "/synthetic/extensions/before/SKILL.md"),
    ];
    event.systemPromptOptions.sections.before = "Added by the earlier extension.";
  }));
  const root = bindRootHook(router, [{ id: "canonical-library:accessible-form/SKILL.md", name: "accessible-form", canonicalPath: realpathSync(accessibleForm) }, { id: "canonical-library:data-migration/SKILL.md", name: "data-migration", canonicalPath: realpathSync(dataMigration) }]);
  const afterSeen = [];
  const after = makeExtension("after-extension", (api) => api.on("before_agent_start", (event) => {
    afterSeen.push(event.systemPromptOptions.skills.map((skill) => skill.name));
    event.systemPromptOptions.sections.after = "Added by the later extension.";
  }));
  const { runner } = makeRunner([before.extension, root.extension, after.extension]);
  const base = baseOptions();
  // Keep prior tool-result text outside the hook input: this adapter changes prompt metadata, not transcript history.
  const conversationHistory = [{ role: "toolResult", content: "Synthetic body for accessible-form; already loaded in a previous turn." }];

  const first = await runPrompt(runner, "Build an accessible form with keyboard navigation and validation messages", base);
  const followUp = await runPrompt(runner, "For that form, verify focus movement, labels, and validation feedback", base);
  const differentTask = await runPrompt(runner, "Plan a relational database migration with data backfill and rollback verification", base);
  const noSkill = await runPrompt(runner, "Explain what a git rebase changes", base);
  const hiddenReaderOptions = { ...base, selectedTools: ["read", "edit"], hiddenTools: ["read"] };
  const hiddenReader = await runPrompt(runner, "Build an accessible form with keyboard navigation and validation messages", hiddenReaderOptions);

  assert.deepEqual(first.result.systemPromptOptions.skills.map((skill) => skill.name), ["manual-native", "before-extension-skill", "accessible-form"]);
  assert.deepEqual(followUp.result.systemPromptOptions.skills.map((skill) => skill.name), ["manual-native", "before-extension-skill", "accessible-form"]);
  assert.deepEqual(differentTask.result.systemPromptOptions.skills.map((skill) => skill.name), ["manual-native", "before-extension-skill", "data-migration"]);
  assert.deepEqual(noSkill.result.systemPromptOptions.skills.map((skill) => skill.name), ["manual-native", "before-extension-skill"]);
  assert.deepEqual(hiddenReader.result.systemPromptOptions.skills.map((skill) => skill.name), ["manual-native", "before-extension-skill"]);
  assert.equal(afterSeen.length, 5, "later extensions run after the task-local hook");
  assert.ok(afterSeen[0]?.includes("accessible-form"));

  for (const result of [first, followUp, differentTask, noSkill]) {
    assert.match(result.text, /<retained>\nKeep this pre-existing section\.\n<\/retained>/);
    assert.match(result.text, /<before>\nAdded by the earlier extension\.\n<\/before>/);
    assert.match(result.text, /<after>\nAdded by the later extension\.\n<\/after>/);
    assert.match(result.text, /Preserve the base addendum\./);
    assert.match(result.text, /Keep this context file\./);
    assert.match(result.text, /Preserve the custom preamble\./);
    assert.doesNotMatch(result.text, /Synthetic body for accessible-form/);
  }
  assert.match(first.text, /<name>accessible-form<\/name>/);
  assert.match(first.text, /<location>[^<]*accessible-form\/SKILL\.md<\/location>/);
  assert.match(first.text, /Use the read tool to load a skill's file/);
  assert.doesNotMatch(first.text, /<name>manual-native<\/name>/, "native Pi keeps manual-only skills out of model-visible metadata");
  assert.doesNotMatch(differentTask.text, /<name>accessible-form<\/name>/, "old metadata is absent from the next run");
  assert.doesNotMatch(noSkill.text, /<name>data-migration<\/name>/, "a no-skill request clears the prior selection");

  const stalePatch = promptApi.diffSystemPromptSections(first.sections, noSkill.sections);
  assert.ok(stalePatch?.skills);
  assert.doesNotMatch(stalePatch.skills, /accessible-form|data-migration/);
  assert.match(conversationHistory[0].content, /Synthetic body for accessible-form/);
  assert.deepEqual(base.skills.map((skill) => skill.name), ["manual-native"], "run options never mutate base skills");
  assert.deepEqual(base.sections, { retained: "Keep this pre-existing section." }, "run options never mutate base sections");
});

test("Pi runner failures, cancellation, branch separation, and duplicate contributions do not leak selections", async (t) => {
  const { router, accessibleForm } = await makeFixture(t);
  const targetPath = "/synthetic/extensions/duplicate/accessible-form/SKILL.md";
  const duplicate = makeExtension("duplicate-extension", (api) => api.on("before_agent_start", (event) => {
    if (!event.prompt.toLowerCase().includes("accessible form")) return;
    event.systemPromptOptions.skills = [...event.systemPromptOptions.skills, promptSkill("accessible-form", targetPath)];
  }));
  const duplicateRoot = bindRootHook(router, [{ id: "canonical-library:accessible-form/SKILL.md", name: "accessible-form", canonicalPath: realpathSync(accessibleForm) }]);
  const duplicateRunner = makeRunner([duplicate.extension, duplicateRoot.extension]).runner;
  const base = baseOptions();
  const duplicateResult = await runPrompt(duplicateRunner, "Build an accessible form with keyboard navigation and validation messages", base);
  assert.equal(duplicateResult.result.systemPromptOptions.skills.filter((skill) => skill.name === "accessible-form").length, 1);

  const cancellationRoot = bindRootHook(router, [{ id: "canonical-library:accessible-form/SKILL.md", name: "accessible-form", canonicalPath: realpathSync(accessibleForm) }]);
  const abortController = new AbortController();
  let activeSignal = abortController.signal;
  const cancellationRunner = makeRunner([cancellationRoot.extension], () => activeSignal).runner;
  abortController.abort();
  const cancelled = await runPrompt(cancellationRunner, "Build an accessible form with keyboard navigation and validation messages", base);
  assert.ok(!cancelled.result.systemPromptOptions.skills.some((skill) => skill.name === "accessible-form"), "an aborted run receives no task-local selection");
  activeSignal = undefined;
  const resumed = await runPrompt(cancellationRunner, "Build an accessible form with keyboard navigation and validation messages", base);
  assert.equal(resumed.result.systemPromptOptions.skills.filter((skill) => skill.name === "accessible-form").length, 1, "a later live run receives its own selection");

  const policyRoot = bindRootHook(router, []);
  const policyRunner = makeRunner([policyRoot.extension]).runner;
  const manual = await runPrompt(policyRunner, "Use the manual-only guide for risk-sensitive security workflows", base);
  const excluded = await runPrompt(policyRunner, "Use excluded-guide for privileged account recovery", base);
  const untrusted = await runPrompt(policyRunner, "Use the untrusted-only cryptographic account recovery secret", base);
  assert.ok(!manual.result.systemPromptOptions.skills.some((skill) => skill.name === "manual-only-guide"));
  assert.ok(!excluded.result.systemPromptOptions.skills.some((skill) => skill.name === "excluded-guide"));
  assert.ok(!untrusted.result.systemPromptOptions.skills.some((skill) => skill.name === "untrusted-secret"));

  const branch = bindRootHook(router, []);
  const branchRunner = makeRunner([branch.extension]).runner;
  const branchOptions = { ...baseOptions(), skills: [] };
  const branchNoSkill = await runPrompt(branchRunner, "Explain what a git rebase changes", branchOptions);
  assert.deepEqual(branchNoSkill.result.systemPromptOptions.skills, [], "a separate branch runner receives no selection from another runner");

  const failureRoot = bindRootHook(router, [{ id: "canonical-library:accessible-form/SKILL.md", name: "accessible-form", canonicalPath: realpathSync(accessibleForm) }]);
  const failure = makeExtension("failing-extension", (api) => api.on("before_agent_start", () => {
    throw new Error("synthetic later-extension failure");
  }));
  const { runner: failureRunner, errors } = makeRunner([failureRoot.extension, failure.extension]);
  const selectedBeforeFailure = await runPrompt(failureRunner, "Build an accessible form with keyboard navigation and validation messages", base);
  assert.ok(selectedBeforeFailure.result.systemPromptOptions.skills.some((skill) => skill.name === "accessible-form"));
  const afterFailure = await runPrompt(failureRunner, "Explain what a git rebase changes", base);
  assert.equal(errors.length, 2, "Pi reports and contains each failing extension handler");
  assert.ok(!afterFailure.result.systemPromptOptions.skills.some((skill) => skill.name === "accessible-form"));
  assert.deepEqual(base.skills.map((skill) => skill.name), ["manual-native"]);
});
