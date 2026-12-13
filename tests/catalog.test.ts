import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSkillCatalog } from "../src/skills/catalog.ts";

function temporaryRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeSkill(root: string, directory: string, frontmatter: string, body = "Body must not enter the catalog."): string {
  const skillDirectory = join(root, directory);
  mkdirSync(skillDirectory, { recursive: true });
  const filePath = join(skillDirectory, "SKILL.md");
  writeFileSync(filePath, `---\n${frontmatter}\n---\n${body}\n`);
  return filePath;
}

test("discovers bounded frontmatter, metadata tags, aliases, and native manual-only restrictions", async (t) => {
  const root = temporaryRoot("skill-catalog-frontmatter-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const filePath = writeSkill(root, "motion-skill", [
    "name: motion-skill",
    "description: Animation timing and anticipation",
    "aliases: [motion craft, movement timing]",
    "disable-model-invocation: true",
    "metadata:",
    "  tags: [animation, motion]",
  ].join("\n"), "metadata:\n  tags: [body-only]\n  aliases: [body-alias]");

  const catalog = await createSkillCatalog({ libraryRoot: root });
  t.after(() => catalog.close());
  const [skill] = catalog.snapshot().skills;

  assert.equal(skill.name, "motion-skill");
  assert.equal(skill.description, "Animation timing and anticipation");
  assert.deepEqual(skill.aliases, ["motion craft", "movement timing"]);
  assert.deepEqual(skill.tags, ["animation", "motion"]);
  assert.equal(skill.disableModelInvocation, true);
  assert.equal(skill.invocationRestriction, "manual-only");
  assert.ok(!skill.aliases.includes("body-alias"));
  assert.ok(!skill.tags.includes("body-only"));
  assert.ok(!("body" in skill));
  assert.equal(skill.canonicalPath, realpathSync(filePath));
});

test("accepts a valid direct markdown skill and ignores malformed metadata", async (t) => {
  const root = temporaryRoot("skill-catalog-direct-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "direct.md"), "---\nname: direct-skill\ndescription: Direct skill file\n---\nbody");
  writeFileSync(join(root, "broken.md"), "---\nname: [invalid\n---\nbody");

  const catalog = await createSkillCatalog({ libraryRoot: root });
  t.after(() => catalog.close());
  assert.deepEqual(catalog.snapshot().skills.map((skill) => skill.name), ["direct-skill"]);
  assert.ok(catalog.snapshot().diagnostics.some((diagnostic) => diagnostic.code === "invalid-frontmatter"));
});

test("does not scan untrusted project scopes or denied quarantine roots", async (t) => {
  const root = temporaryRoot("skill-catalog-library-");
  const project = temporaryRoot("skill-catalog-untrusted-");
  const quarantine = temporaryRoot("skill-catalog-quarantine-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  t.after(() => rmSync(quarantine, { recursive: true, force: true }));
  writeSkill(project, "untrusted-only-sentinel", "name: untrusted-only-sentinel\ndescription: untrusted content");
  writeSkill(quarantine, "quarantined-sentinel", "name: quarantined-sentinel\ndescription: quarantined content");

  const catalog = await createSkillCatalog({
    libraryRoot: root,
    scopes: [
      { id: "untrusted-project", root: project, kind: "project", trusted: false },
      { id: "quarantine-scope", root: quarantine, kind: "package", trusted: true },
    ],
    deniedRoots: [quarantine],
  });
  t.after(() => catalog.close());

  assert.deepEqual(catalog.snapshot().skills, []);
  assert.ok(catalog.snapshot().diagnostics.some((diagnostic) => diagnostic.code === "untrusted-scope"));
  assert.ok(catalog.snapshot().diagnostics.some((diagnostic) => diagnostic.code === "denied-root"));
});

test("applies canonical path exclusions before reading skill metadata", async (t) => {
  const root = temporaryRoot("skill-catalog-excluded-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const excluded = writeSkill(root, "neon-postgres", "name: neon-postgres\ndescription: excluded skill");

  const catalog = await createSkillCatalog({ libraryRoot: root, policyExcludedPaths: [excluded] });
  t.after(() => catalog.close());

  assert.deepEqual(catalog.snapshot().skills, []);
  assert.ok(catalog.snapshot().blockedSkillNames.includes("neon-postgres"));
});

test("rejects symlinks that escape an authorized root", async (t) => {
  const root = temporaryRoot("skill-catalog-symlink-root-");
  const outside = temporaryRoot("skill-catalog-symlink-outside-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const outsideFile = writeSkill(outside, "outside-sentinel", "name: outside-sentinel\ndescription: outside scope");
  symlinkSync(outsideFile, join(root, "outside.md"));

  const catalog = await createSkillCatalog({ libraryRoot: root });
  t.after(() => catalog.close());

  assert.deepEqual(catalog.snapshot().skills, []);
  assert.ok(catalog.snapshot().diagnostics.some((diagnostic) => diagnostic.code === "outside-scope"));
});

test("keeps duplicate names visible but marks the collision instead of choosing a winner", async (t) => {
  const library = temporaryRoot("skill-catalog-duplicate-library-");
  const project = temporaryRoot("skill-catalog-duplicate-project-");
  t.after(() => rmSync(library, { recursive: true, force: true }));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  writeSkill(library, "shared", "name: shared-tool\ndescription: canonical description");
  writeSkill(project, "shared", "name: shared-tool\ndescription: project description");

  const catalog = await createSkillCatalog({
    libraryRoot: library,
    scopes: [{ id: "trusted-project", root: project, kind: "project", trusted: true }],
  });
  t.after(() => catalog.close());

  assert.equal(catalog.snapshot().skills.filter((skill) => skill.name === "shared-tool").length, 2);
  assert.equal(catalog.snapshot().nameCollisions[0]?.name, "shared-tool");
});

test("refreshes one changed file incrementally and removes deleted metadata", async (t) => {
  const root = temporaryRoot("skill-catalog-refresh-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const filePath = writeSkill(root, "refreshable", "name: refreshable\ndescription: original phrase");
  writeSkill(root, "stable", "name: stable\ndescription: unchanged phrase");

  const catalog = await createSkillCatalog({ libraryRoot: root });
  t.after(() => catalog.close());
  const beforeRevision = catalog.snapshot().revision;
  writeFileSync(filePath, "---\nname: refreshable\ndescription: revised phrase\n---\nbody");

  const changed = await catalog.refreshPath(filePath);
  assert.equal(changed.processedFiles, 1);
  assert.equal(changed.upserted[0]?.description, "revised phrase");
  assert.equal(catalog.snapshot().revision, beforeRevision + 1);

  rmSync(filePath);
  const removed = await catalog.refreshPath(filePath);
  assert.equal(removed.removedIds.length, 1);
  assert.ok(!catalog.snapshot().skills.some((skill) => skill.name === "refreshable"));
  assert.ok(catalog.snapshot().skills.some((skill) => skill.name === "stable"));
});

test("watch events incrementally refresh changed frontmatter", async (t) => {
  const root = temporaryRoot("skill-catalog-watch-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const filePath = writeSkill(root, "watched", "name: watched\ndescription: original watch phrase");
  const catalog = await createSkillCatalog({ libraryRoot: root, watch: true });
  t.after(() => catalog.close());

  let resolveChange: ((change: Awaited<ReturnType<typeof catalog.refreshPath>>) => void) | undefined;
  const changed = new Promise<Awaited<ReturnType<typeof catalog.refreshPath>>>((resolve) => {
    resolveChange = resolve;
  });
  const unsubscribe = catalog.subscribe((change) => {
    if (change.upserted.some((skill) => skill.name === "watched")) resolveChange?.(change);
  });
  t.after(unsubscribe);

  writeFileSync(filePath, "---\nname: watched\ndescription: revised watch phrase\n---\nbody");
  const result = await Promise.race([
    changed,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
  ]);

  assert.ok(result, "No incremental catalog change arrived from the filesystem watcher");
  assert.equal(result.processedFiles, 1);
  assert.equal(result.upserted[0]?.description, "revised watch phrase");
});

test("reconcile detects new, removed, and changed skills since last refresh", async (t) => {
  const root = temporaryRoot("skill-catalog-reconcile-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const alphaPath = writeSkill(root, "alpha-skill", "name: alpha-skill\ndescription: alpha");
  writeSkill(root, "beta-skill", "name: beta-skill\ndescription: beta");

  const catalog = await createSkillCatalog({ libraryRoot: root });
  t.after(() => catalog.close());
  await catalog.refresh();
  const before = catalog.reconcile();
  assert.deepEqual(before.newSkills, []);
  assert.deepEqual(before.removedSkills, []);
  assert.deepEqual(before.changedSkills, []);

  // Add a new skill
  writeSkill(root, "gamma-skill", "name: gamma-skill\ndescription: gamma");
  await catalog.refresh();
  const after = catalog.reconcile();
  assert.equal(after.newSkills.length, 1);
  assert.equal(after.newSkills[0].name, "gamma-skill");

  // Change an existing skill
  writeFileSync(alphaPath, "---\nname: alpha-skill\ndescription: alpha revised\n---\nbody");
  await catalog.refreshPath(alphaPath);
  const afterChange = catalog.reconcile();
  assert.equal(afterChange.changedSkills.length, 1);
  assert.equal(afterChange.changedSkills[0].before.description, "alpha");
  assert.equal(afterChange.changedSkills[0].after.description, "alpha revised");
});

test("reconcile detects removed skill when file is deleted", async (t) => {
  const root = temporaryRoot("skill-catalog-removed-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeSkill(root, "to-be-removed", "name: to-be-removed\ndescription: will be deleted");

  const catalog = await createSkillCatalog({ libraryRoot: root });
  t.after(() => catalog.close());
  await catalog.refresh();

  rmSync(join(root, "to-be-removed"), { recursive: true, force: true });
  await catalog.refresh();
  const report = catalog.reconcile();
  assert.equal(report.removedSkills.length, 1);
  assert.equal(report.removedSkills[0].name, "to-be-removed");
});

test("rename preserves catalog consistency via refreshPath", async (t) => {
  const root = temporaryRoot("skill-catalog-rename-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const oldPath = writeSkill(root, "old-name", "name: old-name\ndescription: renamed skill");

  const catalog = await createSkillCatalog({ libraryRoot: root });
  t.after(() => catalog.close());
  await catalog.refresh();

  // Rename the skill directory (skill moved)
  const newDir = join(root, "new-name");
  mkdirSync(newDir, { recursive: true });
  const newPath = join(newDir, "SKILL.md");
  writeFileSync(newPath, "---\nname: new-name\ndescription: renamed skill\n---\nbody");
  rmSync(oldPath);

  await catalog.refreshPath(newPath);
  await catalog.refreshPath(oldPath);
  const skills = catalog.snapshot().skills.map((skill) => skill.name);
  assert.ok(skills.includes("new-name"));
  assert.ok(!skills.includes("old-name"));
});

test("missed watcher events are recovered by full refresh while Pi remains running", async (t) => {
  const root = temporaryRoot("skill-catalog-missed-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeSkill(root, "missed-skill", "name: missed-skill\ndescription: original");
  const catalog = await createSkillCatalog({ libraryRoot: root, watch: true });
  t.after(() => catalog.close());

  // Close and reopen watchers to simulate Pi remaining running while watcher
  // was temporarily detached; then force a full refresh to catch up.
  catalog.close();

  const catalog2 = await createSkillCatalog({ libraryRoot: root, watch: true });
  t.after(() => catalog2.close());

  writeFileSync(join(root, "missed-skill", "SKILL.md"), "---\nname: missed-skill\ndescription: after watcher reattached\n---\nbody");
  const refreshed = await catalog2.refresh();
  assert.ok(refreshed.upserted.some((skill) => skill.description === "after watcher reattached"));
});
