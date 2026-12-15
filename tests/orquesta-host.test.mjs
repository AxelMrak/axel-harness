import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const piPackageRoot = process.env.PI_CODING_AGENT_PACKAGE;
if (!piPackageRoot) throw new Error("Set PI_CODING_AGENT_PACKAGE to the installed Pi 1.8.0 package root");
const pi = await import(pathToFileURL(join(piPackageRoot, "dist/index.js")).href);
const piLoader = await import(pathToFileURL(join(piPackageRoot, "dist/core/extensions/loader.js")).href);
assert.equal(JSON.parse(readFileSync(join(piPackageRoot, "package.json"), "utf8")).version, "1.8.0");
assert.equal(typeof pi.ExtensionRunner, "function", "the test requires the installed Pi 1.8 extension runtime");

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orquesta-pi-host-")));
  const home = join(root, "home");
  const agentDir = join(home, ".pi", "agent");
  const libraryRoot = join(home, ".agents", "library");
  mkdirSync(agentDir, { recursive: true });
  const releaseNodeModules = join(agentDir, "install", "releases", "1.8.0", "node_modules");
  const piLink = join(releaseNodeModules, "@earendil-works", "pi-coding-agent");
  mkdirSync(join(piLink, ".."), { recursive: true });
  symlinkSync(piPackageRoot, piLink, "dir");
  writeFileSync(join(agentDir, "install", "current-version"), "1.8.0\n");
  const addSkill = (dirname, name, description, extra = "") => {
    const dir = join(libraryRoot, dirname);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n${extra}---\nbody\n`);
    return join(dir, "SKILL.md");
  };
  const ordinaryDescription = "Accessible forms, labels, keyboard navigation, and validation messages";
  const ordinaryPrompt = "Accessible forms, labels, keyboard navigation, and validation messages";
  const ordinaryPath = addSkill("accessible-form", "accessible-form", ordinaryDescription);
  const manualDescription = "Manual-only security guide credentials";
  const manualPath = addSkill("manual-only", "manual-only", manualDescription, "disable-model-invocation: true\n");
  const manifestPath = join(agentDir, "orquesta-authorization.json");
  const manifest = (entries = []) => writeFileSync(manifestPath, JSON.stringify({ version: 1, entries: entries.map(({ name, path, description }) => ({
    id: `canonical-library:${relative(libraryRoot, path).split(sep).join("/")}`, name, canonicalPath: realpathSync(path), description, scopes: ["root-turn"],
    version: 1,
  })) }));
  manifest([
    { name: "accessible-form", path: ordinaryPath, description: ordinaryDescription },
    { name: "manual-only", path: manualPath, description: manualDescription },
  ]);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, home, agentDir, libraryRoot, manifestPath, manifest, ordinaryDescription, ordinaryPrompt, ordinaryPath, manualDescription, manualPath, addSkill };
}

function loaderCheckout(t) {
  const checkout = realpathSync(mkdtempSync(join(tmpdir(), "orquesta-loader-checkout-")));
  cpSync(new URL("../src", import.meta.url), join(checkout, "src"), { recursive: true });
  symlinkSync(join(piPackageRoot, "..", ".."), join(checkout, "node_modules"), "dir");
  writeFileSync(join(checkout, ".gitignore"), "node_modules\n");
  execFileSync("git", ["init", "-q"], { cwd: checkout });
  execFileSync("git", ["config", "user.email", "test@example.invalid"], { cwd: checkout });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: checkout });
  execFileSync("git", ["add", "src", ".gitignore"], { cwd: checkout });
  execFileSync("git", ["commit", "-qm", "synthetic pinned fixture"], { cwd: checkout });
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" }).trim();
  const template = readFileSync(new URL("../deploy-orquesta-loader.ts.template", import.meta.url), "utf8");
  const rendered = template.replace("__VERIFIED_CHECKOUT_PATH__", checkout).replace("__VERIFIED_COMMIT_SHA__", revision);
  const loaderDir = mkdtempSync(join(tmpdir(), "orquesta-rendered-loader-"));
  const loader = join(loaderDir, "loader.ts");
  writeFileSync(loader, rendered);
  t.after(() => { rmSync(checkout, { recursive: true, force: true }); rmSync(loaderDir, { recursive: true, force: true }); });
  return { checkout, revision, loader, template };
}

function runnerFor(extension, root) {
  const runner = new pi.ExtensionRunner([extension], pi.createExtensionRuntime(), root, pi.SessionManager.inMemory(root), {});
  const noop = () => undefined;
  runner.bindCore({
    sendMessage: noop, sendUserMessage: noop, appendEntry: noop, appendUsage: noop,
    setSessionName: noop, getSessionName: () => undefined, setLabel: noop, getActiveTools: () => ["read"],
    getAllTools: () => [], getSettings: () => ({}), setActiveTools: noop, refreshTools: noop,
    getCommands: () => [], setModel: async () => undefined, getThinkingLevel: () => "medium", setThinkingLevel: noop,
  }, {
    getModel: () => undefined, getScopedModels: () => [], isIdle: () => true, isProjectTrusted: () => true,
    getSignal: () => undefined, abort: noop, hasPendingMessages: () => false, shutdown: noop,
    getContextUsage: () => undefined, compact: noop, getSystemPrompt: () => "",
  });
  return runner;
}

async function promptSkill(runner, prompt) {
  const options = { selectedTools: ["read", "bash"], hiddenTools: [], skills: [], sections: { retained: "keep" }, contextFiles: [] };
  const result = await runner.emitBeforeAgentStart({ messageType: "user", prompt }, options);
  return result.systemPromptOptions.skills;
}

async function waitForSkill(runner, name, prompt, expected) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const skills = await promptSkill(runner, prompt);
    if (skills.some((skill) => skill.name === name) === expected) return skills;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return promptSkill(runner, prompt);
}

test("rendered pinned loader registers with Pi 1.8 and host discovers watched catalog changes", async (t) => {
  const files = fixture(t);
  const pinned = loaderCheckout(t);
  const priorHome = process.env.HOME;
  const priorHomedir = os.homedir;
  os.homedir = () => files.home;
  syncBuiltinESMExports();
  process.env.HOME = files.home;
  try {
    // Load the rendered extension factory through Pi's own extension loader, then dispatch via Pi's runner.
    const { createJiti } = await import(pathToFileURL(join(piPackageRoot, "..", "..", "jiti", "lib", "jiti.mjs")).href);
    const extensionLoader = createJiti(import.meta.url);
    const { default: loadPinned } = await extensionLoader.import(pinned.loader);
    let host;
    t.after(() => host?.dispose());
    const extension = await piLoader.loadExtensionFromFactory(async (api) => {
      const boundApi = new Proxy(api, { get(target, key) { const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value; } });
      host = await loadPinned(boundApi);
    }, files.root, undefined, pi.createExtensionRuntime());
    assert.ok(host, "the rendered loader initialized the host through Pi 1.8's extension loader");
    const runner = runnerFor(extension, files.root);
    assert.ok(extension.handlers.get("before_agent_start")?.length, "Pi 1.8 registered the host lifecycle hook");
    const initial = await promptSkill(runner, files.ordinaryPrompt);
    assert.deepEqual(initial.map((skill) => skill.name), ["accessible-form"], "host discovery activates the authorized canonical skill");
    assert.deepEqual(await promptSkill(runner, files.manualDescription), [], "manual-only skill remains ineligible for automatic activation");
    const tool = extension.tools.get("orquesta").definition;
    const task = { id: 1, status: "pending", subject: "Implement validation", metadata: {} };
    const init = { action: "initialize", taskId: 1, kind: "implementation", track: "FAST", intent: "authorized-execution", criteria: [] };
    let prompts = 0;
    const context = {
      cwd: files.root, sessionManager: runner.createContext().sessionManager, tools: [], hasUI: true,
      ui: { confirm: async () => {
        if (++prompts === 1) await runner.emitInput("extension input", [], "extension");
        return true;
      } },
      executeTool: async (name, command) => {
        assert.equal(name, "todo");
        if (command.action === "update") Object.assign(task.metadata, command.metadata);
        return { isError: false, result: { details: { tasks: [structuredClone(task)] } } };
      },
    };
    const execute = (action) => tool.execute("test", action, undefined, undefined, context);
    await runner.emitInput("Implement validation", [], "interactive");
    await assert.rejects(execute(init), /host confirmation/u);
    assert.equal(prompts, 1);
    assert.deepEqual(task.metadata, {});
    await runner.emitInput("Implement validation", [], "interactive");
    await execute(init);
    assert.equal(task.metadata.orquesta.intent, "authorized-execution");
    await execute({ action: "read", taskId: 1 });
    assert.equal(prompts, 2, "reading approved state does not request fresh permission");

    const renamedPath = files.addSkill("renamed", "forms-a11y", files.ordinaryDescription);
    rmSync(join(files.libraryRoot, "accessible-form"), { recursive: true });
    files.manifest([{ name: "forms-a11y", path: renamedPath, description: files.ordinaryDescription }]);
    const renamed = await waitForSkill(runner, "forms-a11y", files.ordinaryPrompt, true);
    assert.deepEqual(renamed.map((skill) => skill.name), ["forms-a11y"], "the host-owned watched router observes rename and removal");
    writeFileSync(renamedPath, `---\nname: forms-a11y\ndescription: ${files.ordinaryDescription}\ndisable-model-invocation: true\n---\nbody\n`);
    assert.deepEqual(await waitForSkill(runner, "forms-a11y", files.ordinaryPrompt, false), [], "changing an authorized skill to manual-only prevents automatic activation");
    files.addSkill("renamed", "forms-a11y", files.ordinaryDescription);
    assert.equal((await waitForSkill(runner, "forms-a11y", files.ordinaryPrompt, true)).length, 1);
    rmSync(join(files.libraryRoot, "renamed"), { recursive: true });
    assert.deepEqual(await waitForSkill(runner, "forms-a11y", files.ordinaryPrompt, false), [], "host no longer resolves a removed skill");
    await runner.emit({ type: "session_shutdown", reason: "quit" });
    assert.equal(extension.handlers.get("before_agent_start")?.length ?? 0, 0, "Pi shutdown must release the host without a separate factory disposer");
    host.dispose();
  } finally {
    if (priorHome === undefined) delete process.env.HOME;
    else process.env.HOME = priorHome;
    os.homedir = priorHomedir;
    syncBuiltinESMExports();
  }
});

test("rendered loader rejects a wrong pin and loads again after the pin is repaired", async (t) => {
  const files = fixture(t);
  const pinned = loaderCheckout(t);
  const priorHomedir = os.homedir;
  os.homedir = () => files.home;
  syncBuiltinESMExports();
  t.after(() => { os.homedir = priorHomedir; syncBuiltinESMExports(); });
  const badLoaderDir = mkdtempSync(join(tmpdir(), "orquesta-wrong-loader-"));
  t.after(() => rmSync(badLoaderDir, { recursive: true, force: true }));
  const badLoader = join(badLoaderDir, "loader.ts");
  writeFileSync(badLoader, pinned.template.replace("__VERIFIED_CHECKOUT_PATH__", pinned.checkout).replace("__VERIFIED_COMMIT_SHA__", "0".repeat(40)));
  const { createJiti } = await import(pathToFileURL(join(piPackageRoot, "..", "..", "jiti", "lib", "jiti.mjs")).href);
  const jiti = createJiti(import.meta.url);
  await assert.rejects(jiti.import(badLoader), /pinned clean revision/u, "rendered loader rejects the wrong immutable revision");
  const { default: loadPinned } = await jiti.import(pinned.loader);
  let host;
  await piLoader.loadExtensionFromFactory(async (api) => {
    const boundApi = new Proxy(api, { get(target, key) { const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value; } });
    host = await loadPinned(boundApi);
  }, pinned.checkout, undefined, pi.createExtensionRuntime());
  assert.equal(typeof host.dispose, "function", "the repaired rendered loader starts through Pi's loader");
  host.dispose();
});
