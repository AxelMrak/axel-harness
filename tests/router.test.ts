import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSkillRouter } from "../src/skills/router.ts";

function temporaryRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeSkill(root: string, directory: string, name: string, description: string, extra = ""): string {
  const skillDirectory = join(root, directory);
  mkdirSync(skillDirectory, { recursive: true });
  const filePath = join(skillDirectory, "SKILL.md");
  writeFileSync(filePath, `---\nname: ${name}\ndescription: ${description}\n${extra}---\nThe body must not be activated or loaded.\n`);
  return filePath;
}

test("manual-only skills can be discovered, recommended, and path-resolved without activation", async (t) => {
  const library = temporaryRoot("skill-router-manual-");
  t.after(() => rmSync(library, { recursive: true, force: true }));
  const filePath = writeSkill(
    library,
    "animation-principles",
    "animation-principles",
    "Principles for animation timing, anticipation, and motion",
    "disable-model-invocation: true\n",
  );

  const router = await createSkillRouter({ libraryRoot: library });
  t.after(() => router.close());
  const discovered = router.discover().find((skill) => skill.name === "animation-principles");
  assert.ok(discovered);
  assert.equal(discovered.invocationRestriction, "manual-only");

  const recommendation = router.recommend("What principles explain animation timing and anticipation?");
  assert.equal(recommendation.decision, "recommend");
  assert.equal(recommendation.selected?.skill.name, "animation-principles");
  assert.equal(recommendation.selected?.invocationRestriction, "manual-only");
  assert.equal(recommendation.selected?.activationStatus, "not-activated");

  const resolution = router.resolve(discovered.id);
  assert.equal(resolution.status, "manual-only");
  assert.equal(resolution.canonicalPath, realpathSync(filePath));
  assert.equal(resolution.activationStatus, "not-activated");
});

test("explicitly excluded skills are not discoverable or recommendable", async (t) => {
  const library = temporaryRoot("skill-router-excluded-");
  t.after(() => rmSync(library, { recursive: true, force: true }));
  const excluded = writeSkill(library, "neon-postgres", "neon-postgres", "Neon Postgres setup and query guidance");
  const router = await createSkillRouter({ libraryRoot: library, policyExcludedPaths: [excluded], policyExcludedNames: ["neon-postgres"] });
  t.after(() => router.close());

  assert.ok(!router.discover().some((skill) => skill.name === "neon-postgres"));
  const recommendation = router.recommend("Recommend the neon-postgres skill for this task");
  assert.equal(recommendation.decision, "policy-blocked");
  assert.equal(recommendation.selected, undefined);
  assert.deepEqual(recommendation.candidates, []);
});

test("untrusted scopes remain unscanned and yield abstention, not activation", async (t) => {
  const library = temporaryRoot("skill-router-trusted-library-");
  const project = temporaryRoot("skill-router-untrusted-project-");
  t.after(() => rmSync(library, { recursive: true, force: true }));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  writeSkill(project, "sentinel", "untrusted-project-only-sentinel", "A secret untrusted-only sentinel skill");

  const router = await createSkillRouter({
    libraryRoot: library,
    scopes: [{ id: "untrusted-project", root: project, kind: "project", trusted: false }],
  });
  t.after(() => router.close());
  const recommendation = router.recommend("Find the untrusted-project-only-sentinel skill");

  assert.equal(recommendation.decision, "abstain");
  assert.equal(recommendation.selected, undefined);
  assert.ok(!router.discover().some((skill) => skill.name === "untrusted-project-only-sentinel"));
  assert.ok(router.discoverDiagnostics().some((diagnostic) => diagnostic.code === "untrusted-scope"));
});

test("duplicate names are reported as ambiguous instead of selecting a source", async (t) => {
  const library = temporaryRoot("skill-router-duplicate-library-");
  const project = temporaryRoot("skill-router-duplicate-project-");
  t.after(() => rmSync(library, { recursive: true, force: true }));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  writeSkill(library, "shared", "shared-tool", "Canonical shared tool for building APIs");
  writeSkill(project, "shared", "shared-tool", "Project shared tool for building APIs");

  const router = await createSkillRouter({
    libraryRoot: library,
    scopes: [{ id: "trusted-project", root: project, kind: "project", trusted: true }],
  });
  t.after(() => router.close());
  const recommendation = router.recommend("Find the shared-tool skill");

  assert.equal(recommendation.decision, "ambiguous");
  assert.equal(recommendation.selected, undefined);
  assert.equal(recommendation.candidates.filter((candidate) => candidate.skill.name === "shared-tool").length, 2);
  assert.equal(router.resolve(recommendation.candidates[0]!.skill.id).status, "ambiguous");
});

test("short vague and unrelated queries abstain", async (t) => {
  const library = temporaryRoot("skill-router-abstention-");
  t.after(() => rmSync(library, { recursive: true, force: true }));
  writeSkill(library, "dashboard-design", "dashboard-design", "Design admin dashboards with clear hierarchy and interaction states");
  writeSkill(library, "make-interfaces-feel-better", "make-interfaces-feel-better", "Make interfaces feel better");
  const router = await createSkillRouter({ libraryRoot: library });
  t.after(() => router.close());

  const vague = router.recommend("Could you make this better?");
  assert.equal(vague.decision, "ambiguous");
  assert.equal(vague.selected, undefined);
  const unrelated = router.recommend("What is the weather in Antarctica right now?");
  assert.equal(unrelated.decision, "abstain");
  assert.equal(unrelated.selected, undefined);
  assert.equal(router.recommend("What is the capital of Atlantis?").decision, "abstain");
});

test("abstains when unrelated wording shares only an incidental term", async (t) => {
  const library = temporaryRoot("skill-router-weak-match-");
  t.after(() => rmSync(library, { recursive: true, force: true }));
  writeSkill(library, "right-note", "right-note", "A note about the right way to use a component");
  const router = await createSkillRouter({ libraryRoot: library });
  t.after(() => router.close());

  const recommendation = router.recommend("What is the weather in Antarctica right now?");
  assert.equal(recommendation.decision, "abstain");
  assert.equal(recommendation.selected, undefined);
});

test("incremental catalog updates update the in-memory ranking index", async (t) => {
  const library = temporaryRoot("skill-router-refresh-");
  t.after(() => rmSync(library, { recursive: true, force: true }));
  const filePath = writeSkill(library, "observability", "observability-guide", "A general operations guide");
  const router = await createSkillRouter({ libraryRoot: library });
  t.after(() => router.close());

  writeFileSync(filePath, "---\nname: observability-guide\ndescription: Observability metrics traces and telemetry\n---\nbody");
  const changes = await router.refreshPath(filePath);
  assert.equal(changes.processedFiles, 1);
  const recommendation = router.recommend("Find observability metrics and traces guidance");
  assert.equal(recommendation.decision, "recommend");
  assert.equal(recommendation.selected?.skill.name, "observability-guide");
});
