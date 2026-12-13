import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSkillRouter } from "../src/skills/router.ts";
import type { SkillRouter } from "../src/skills/types.ts";

const adapterModulePath = ["../src/orquesta", "pi-skill-adapter.ts"].join("/");
const adapterModule = await import(adapterModulePath).catch(() => undefined) as {
  registerPiRootSkillActivationHook?: (
    pi: BeforeAgentStartApi,
    router: Pick<SkillRouter, "recommend" | "resolve">,
    getAuthorizationManifest: () => { version: number; entries: Array<{ id: string; name: string; canonicalPath: string; scopes: string[]; source: string; nativeInvocation: string; invocationRestriction: string; description: string; version: number; createdAt: string; updatedAt: string }> } | undefined,
  ) => () => void;
} | undefined;
const registerPiRootSkillActivationHook = adapterModule?.registerPiRootSkillActivationHook;

interface PromptSkill {
  name: string;
  description: string;
  filePath: string;
  baseDir: string;
  sourceInfo: { path: string; source: string; scope: "user" | "project" | "temporary"; origin: "package" | "top-level"; baseDir?: string };
  disableModelInvocation: boolean;
}

interface PromptOptions {
  cwd: string;
  selectedTools: string[];
  skills: PromptSkill[];
  sections: Record<string, string>;
  customPrompt?: string;
  forceSystemPrompt?: string;
  appendSystemPrompt?: string;
  contextFiles?: Array<{ path: string; content: string }>;
  [key: string]: unknown;
}

interface BeforeAgentStartEvent {
  type: "before_agent_start";
  messageType: "user" | "custom";
  prompt?: string;
  systemPromptOptions: PromptOptions;
}

interface HookContext {
  signal?: AbortSignal;
}

interface BeforeAgentStartApi {
  on(event: "before_agent_start", handler: (event: BeforeAgentStartEvent, context: HookContext) => void): () => void;
}

function writeSkill(root: string, name: string, description: string, extra = ""): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "SKILL.md");
  writeFileSync(file, `---\nname: ${name}\ndescription: ${description}\n${extra}---\nSynthetic body for ${name}.\n`);
  return file;
}

function baseOptions(overrides: Partial<PromptOptions> = {}): PromptOptions {
  return {
    cwd: "/isolated-workspace",
    selectedTools: ["read", "bash", "edit"],
    skills: [],
    sections: { retained: "keep this extension section" },
    customPrompt: "keep the custom preamble",
    appendSystemPrompt: "keep the existing addendum",
    contextFiles: [{ path: "/isolated-workspace/AGENTS.md", content: "keep existing project context" }],
    ...overrides,
  };
}

function userEvent(prompt: string, options = baseOptions()): BeforeAgentStartEvent {
  return { type: "before_agent_start", messageType: "user", prompt, systemPromptOptions: options };
}

function installHook(
  router: Pick<SkillRouter, "recommend" | "resolve">,
  manifestEntries?: Array<{ id: string; name: string; canonicalPath: string; description?: string }>,
) {
  let handler: ((event: BeforeAgentStartEvent, context: HookContext) => void) | undefined;
  const pi = {
    on(event: "before_agent_start", callback: (event: BeforeAgentStartEvent, context: HookContext) => void) {
      assert.equal(event, "before_agent_start");
      handler = callback;
      return () => { handler = undefined; };
    },
  } as BeforeAgentStartApi;
  if (typeof registerPiRootSkillActivationHook !== "function") assert.fail("root-turn hook export is missing");
  const dispose = registerPiRootSkillActivationHook(pi, router, () => ({
    version: 1,
    entries: (manifestEntries ?? []).map((entry) => ({
      ...entry,
      scopes: ["root-turn"],
      source: "canonical-library",
      nativeInvocation: "enabled",
      invocationRestriction: "none",
      description: entry.description ?? "Test skill",
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })),
  }));
  return {
    dispose,
    invoke(event: BeforeAgentStartEvent, context: HookContext = {}) {
      assert.ok(handler, "root-turn hook is registered");
      handler(event, context);
    },
  };
}

async function createSyntheticRouter() {
  const library = mkdtempSync(join(tmpdir(), "orquesta-root-skills-"));
  const accessibleForm = writeSkill(library, "accessible-form", "Accessible forms, labels, keyboard navigation, and validation messages");
  const webDialog = writeSkill(library, "web-dialog", "Accessible web dialogs, modal focus management, keyboard interaction, and browser forms");
  const dataMigration = writeSkill(library, "data-migration", "Relational database migration planning, schema changes, and rollback verification");
  const manualOnly = writeSkill(library, "manual-only-guide", "Manual-only guide for risk-sensitive security workflows", "disable-model-invocation: true\n");
  const excluded = writeSkill(library, "excluded-guide", "Excluded security guide for privileged account recovery");
  const oversized = writeSkill(library, "oversized-description", `Large metadata ${"detail ".repeat(150)}`);
  const router = await createSkillRouter({
    libraryRoot: library,
    nativeSkillPaths: [],
    policyExcludedPaths: [excluded],
    policyExcludedNames: ["excluded-guide"],
  });
  return { library, router, accessibleForm, webDialog, dataMigration, manualOnly, excluded, oversized };
}

test("activates one trusted canonical skill that is model-invocable but absent from global skill paths", async (t) => {
  const fixture = await createSyntheticRouter();
  t.after(() => { fixture.router.close(); rmSync(fixture.library, { recursive: true, force: true }); });
  const hook = installHook(fixture.router, [{ id: `canonical-library:accessible-form/SKILL.md`, name: "accessible-form", canonicalPath: realpathSync(fixture.accessibleForm) }]);
  t.after(hook.dispose);
  const original = baseOptions();
  const event = userEvent("Build an accessible form with keyboard navigation and validation messages", baseOptions({ ...original }));

  hook.invoke(event);

  assert.equal(event.systemPromptOptions.skills.length, 1);
  assert.equal(event.systemPromptOptions.skills[0]?.name, "accessible-form");
  assert.equal(event.systemPromptOptions.skills[0]?.disableModelInvocation, false);
  assert.equal(event.systemPromptOptions.skills[0]?.filePath, realpathSync(fixture.accessibleForm));
  assert.deepEqual(event.systemPromptOptions.sections, original.sections);
  assert.equal(event.systemPromptOptions.customPrompt, original.customPrompt);
  assert.equal(event.systemPromptOptions.appendSystemPrompt, original.appendSystemPrompt);
  assert.deepEqual(event.systemPromptOptions.contextFiles, original.contextFiles);
  assert.deepEqual(original.skills, [], "the permanent base skill list is unchanged");
});

test("reselects task-local metadata on each request and does not leak old or empty selections", async (t) => {
  const fixture = await createSyntheticRouter();
  t.after(() => { fixture.router.close(); rmSync(fixture.library, { recursive: true, force: true }); });
  const hook = installHook(fixture.router, [{ id: `canonical-library:web-dialog/SKILL.md`, name: "web-dialog", canonicalPath: realpathSync(fixture.webDialog) }, { id: `canonical-library:data-migration/SKILL.md`, name: "data-migration", canonicalPath: realpathSync(fixture.dataMigration) }]);
  t.after(hook.dispose);
  const base = baseOptions();
  const first = userEvent("Plan a web dialog with modal focus management and keyboard interaction", baseOptions({ skills: [...base.skills] }));
  const second = userEvent("Plan a relational database migration with rollback verification", baseOptions({ skills: [...base.skills] }));
  const unrelated = userEvent("Explain what a rebase changes in git history", baseOptions({ skills: [...base.skills] }));

  hook.invoke(first);
  hook.invoke(second);
  hook.invoke(unrelated);

  assert.deepEqual(first.systemPromptOptions.skills.map((skill) => skill.name), ["web-dialog"]);
  assert.deepEqual(second.systemPromptOptions.skills.map((skill) => skill.name), ["data-migration"]);
  assert.deepEqual(unrelated.systemPromptOptions.skills, []);
  assert.deepEqual(base.skills, []);
});

test("re-evaluates relevant same-task follow-ups without storing task or session state", async (t) => {
  const fixture = await createSyntheticRouter();
  t.after(() => { fixture.router.close(); rmSync(fixture.library, { recursive: true, force: true }); });
  const hook = installHook(fixture.router, [{ id: `canonical-library:accessible-form/SKILL.md`, name: "accessible-form", canonicalPath: realpathSync(fixture.accessibleForm) }, { id: `canonical-library:web-dialog/SKILL.md`, name: "web-dialog", canonicalPath: realpathSync(fixture.webDialog) }, { id: `canonical-library:data-migration/SKILL.md`, name: "data-migration", canonicalPath: realpathSync(fixture.dataMigration) }]);
  t.after(hook.dispose);
  const first = userEvent("Build an accessible form with keyboard navigation and validation messages");
  const followUp = userEvent("For that form, verify focus movement, labels, and validation feedback");

  hook.invoke(first);
  hook.invoke(followUp);

  assert.deepEqual(first.systemPromptOptions.skills.map((skill) => skill.name), ["accessible-form"]);
  assert.deepEqual(followUp.systemPromptOptions.skills.map((skill) => skill.name), ["accessible-form"]);
  assert.notEqual(first.systemPromptOptions.skills, followUp.systemPromptOptions.skills);
});

test("does not automatically activate manual-only, excluded, or untrusted skills", async (t) => {
  const fixture = await createSyntheticRouter();
  const untrustedRoot = mkdtempSync(join(tmpdir(), "orquesta-untrusted-skills-"));
  writeSkill(untrustedRoot, "untrusted-secret", "Untrusted-only cryptographic account recovery secret");
  const router = await createSkillRouter({
    libraryRoot: fixture.library,
    nativeSkillPaths: [],
    policyExcludedPaths: [fixture.excluded],
    policyExcludedNames: ["excluded-guide"],
    scopes: [{ id: "untrusted-project", root: untrustedRoot, kind: "project", trusted: false }],
  });
  t.after(() => {
    fixture.router.close();
    router.close();
    rmSync(fixture.library, { recursive: true, force: true });
    rmSync(untrustedRoot, { recursive: true, force: true });
  });
  const hook = installHook(router, []);
  t.after(hook.dispose);
  const manual = userEvent("Use the manual-only guide for risk-sensitive security workflows");
  const excluded = userEvent("Use excluded-guide for privileged account recovery");
  const untrusted = userEvent("Use the untrusted-only cryptographic account recovery secret");

  hook.invoke(manual);
  hook.invoke(excluded);
  hook.invoke(untrusted);

  assert.deepEqual(manual.systemPromptOptions.skills, []);
  assert.deepEqual(excluded.systemPromptOptions.skills, []);
  assert.deepEqual(untrusted.systemPromptOptions.skills, []);
  assert.ok(fixture.router.discover().some((skill) => skill.filePath === fixture.manualOnly));
});

test("does not duplicate a selected skill already contributed by Pi or another extension", async (t) => {
  const fixture = await createSyntheticRouter();
  t.after(() => { fixture.router.close(); rmSync(fixture.library, { recursive: true, force: true }); });
  const hook = installHook(fixture.router, []);
  t.after(hook.dispose);
  const existing: PromptSkill = {
    name: "accessible-form",
    description: "Existing extension contribution",
    filePath: "/extension/accessible-form/SKILL.md",
    baseDir: "/extension/accessible-form",
    sourceInfo: { path: "/extension/accessible-form/SKILL.md", source: "fixture", scope: "user", origin: "top-level" },
    disableModelInvocation: false,
  };
  const event = userEvent(
    "Build an accessible form with keyboard navigation and validation messages",
    baseOptions({ skills: [existing] }),
  );

  hook.invoke(event);

  assert.deepEqual(event.systemPromptOptions.skills, [existing]);
});

test("skips activation when prompt replacement, an extension skills section, or no native reader owns the prompt", async (t) => {
  const fixture = await createSyntheticRouter();
  t.after(() => { fixture.router.close(); rmSync(fixture.library, { recursive: true, force: true }); });
  const hook = installHook(fixture.router, []);
  t.after(hook.dispose);
  const query = "Build an accessible form with keyboard navigation and validation messages";
  const replacedPrompt = userEvent(query, baseOptions({ forceSystemPrompt: "extension-owned full prompt" }));
  const emptyReplacedPrompt = userEvent(query, baseOptions({ forceSystemPrompt: "" }));
  const replacedSection = userEvent(query, baseOptions({ sections: { skills: "extension-owned skill section" } }));
  const noReader = userEvent(query, baseOptions({ selectedTools: ["edit", "write"] }));
  const hiddenReader = userEvent(query, baseOptions({ selectedTools: ["read", "edit"], hiddenTools: ["read"] }));
  const extensionMessage = { ...userEvent(query), messageType: "custom" as const };

  hook.invoke(replacedPrompt);
  hook.invoke(emptyReplacedPrompt);
  hook.invoke(replacedSection);
  hook.invoke(noReader);
  hook.invoke(hiddenReader);
  hook.invoke(extensionMessage);

  assert.deepEqual(replacedPrompt.systemPromptOptions.skills, []);
  assert.deepEqual(emptyReplacedPrompt.systemPromptOptions.skills, []);
  assert.deepEqual(replacedSection.systemPromptOptions.skills, []);
  assert.deepEqual(noReader.systemPromptOptions.skills, []);
  assert.deepEqual(hiddenReader.systemPromptOptions.skills, []);
  assert.deepEqual(extensionMessage.systemPromptOptions.skills, []);
});

test("fails closed on oversized metadata and skips an already-aborted run", async (t) => {
  const fixture = await createSyntheticRouter();
  t.after(() => { fixture.router.close(); rmSync(fixture.library, { recursive: true, force: true }); });
  let recommendationCalls = 0;
  const router = {
    recommend(query: string) {
      recommendationCalls += 1;
      return fixture.router.recommend(query);
    },
    resolve(id: string) { return fixture.router.resolve(id); },
  };
  const hook = installHook(router, []);
  t.after(hook.dispose);
  const oversized = userEvent("Find large metadata detail detail in this synthetic skill");
  const longPrompt = userEvent("x".repeat(16_385));
  const controller = new AbortController();
  controller.abort();
  const cancelled = userEvent("Build an accessible form with keyboard navigation and validation messages");

  hook.invoke(oversized);
  hook.invoke(longPrompt);
  hook.invoke(cancelled, { signal: controller.signal });

  assert.deepEqual(oversized.systemPromptOptions.skills, []);
  assert.deepEqual(longPrompt.systemPromptOptions.skills, []);
  assert.deepEqual(cancelled.systemPromptOptions.skills, []);
  assert.equal(recommendationCalls, 1, "over-limit and aborted prompts do not invoke the router");
});

test("does not retain activation after a routing failure and can recover on the next run", async (t) => {
  const fixture = await createSyntheticRouter();
  t.after(() => { fixture.router.close(); rmSync(fixture.library, { recursive: true, force: true }); });
  let fail = true;
  const router = {
    recommend(query: string) {
      if (fail) throw new Error("synthetic router failure");
      return fixture.router.recommend(query);
    },
    resolve(id: string) { return fixture.router.resolve(id); },
  };
  const hook = installHook(router, [{ id: `canonical-library:accessible-form/SKILL.md`, name: "accessible-form", canonicalPath: realpathSync(fixture.accessibleForm) }]);
  t.after(hook.dispose);
  const failed = userEvent("Build an accessible form with keyboard navigation and validation messages");

  assert.throws(() => hook.invoke(failed), /synthetic router failure/);
  assert.deepEqual(failed.systemPromptOptions.skills, []);
  fail = false;
  const recovered = userEvent("Build an accessible form with keyboard navigation and validation messages");
  hook.invoke(recovered);
  assert.deepEqual(recovered.systemPromptOptions.skills.map((skill) => skill.name), ["accessible-form"]);
});
