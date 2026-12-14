import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateAuthorization,
  createEmptyManifest,
  createAuthorizationEntry,
  upsertEntry,
  removeEntry,
  validateManifest,
  getAuthorizedSkillsForScope,
  type SkillAuthorizationManifest,
} from "../src/orquesta/authorization.ts";
import type { SkillMetadata } from "../src/skills/types.ts";

const metadata = (): SkillMetadata => ({
  id: "canonical-library:trusted/skill/SKILL.md",
  name: "trusted-skill",
  description: "Test trusted skill",
  aliases: [],
  tags: [],
  filePath: "/trusted/skill/SKILL.md",
  canonicalPath: "/trusted/skill/SKILL.md",
  scopeId: "canonical-library",
  source: "canonical-library",
  disableModelInvocation: false,
  nativeInvocation: "not-discovered",
  invocationRestriction: "manual-only",
});

const baseEntry = createAuthorizationEntry(
  "canonical-library:trusted/skill/SKILL.md",
  "trusted-skill",
  "/trusted/skill/SKILL.md",
  ["root-turn", "child-subagent"],
  "Test trusted skill",
);

function manifestWith(entry: ReturnType<typeof createAuthorizationEntry>): SkillAuthorizationManifest {
  return { version: 1, entries: [entry] };
}

test("default deny rejects unknown skill", () => {
  const result = evaluateAuthorization(createEmptyManifest(), "canonical-library:x/SKILL.md", "x", "/x/SKILL.md", "root-turn", metadata());
  assert.equal(result.authorized, false);
  assert.equal(result.reason, "no matching authorization entry (default deny)");
});

test("default deny rejects skill without manifest", () => {
  const result = evaluateAuthorization(undefined, "canonical-library:x/SKILL.md", "x", "/x/SKILL.md", "root-turn", metadata());
  assert.equal(result.authorized, false);
  assert.equal(result.reason, "no authorization manifest configured");
});

test("exact match authorizes root-turn skill", () => {
  const result = evaluateAuthorization(manifestWith(baseEntry), "canonical-library:trusted/skill/SKILL.md", "trusted-skill", "/trusted/skill/SKILL.md", "root-turn", metadata());
  assert.equal(result.authorized, true);
});

test("wrong scope denies", () => {
  const childOnly = createAuthorizationEntry(
    "canonical-library:trusted/skill/SKILL.md",
    "trusted-skill",
    "/trusted/skill/SKILL.md",
    ["child-subagent"],
    "Test trusted skill",
  );
  const result = evaluateAuthorization(manifestWith(childOnly), "canonical-library:trusted/skill/SKILL.md", "trusted-skill", "/trusted/skill/SKILL.md", "root-turn", metadata());
  assert.equal(result.authorized, false);
  assert.equal(result.reason, "scope root-turn not authorized for this skill");
});

test("wrong id denies (exact identity required)", () => {
  const result = evaluateAuthorization(manifestWith(baseEntry), "canonical-library:other/skill/SKILL.md", "trusted-skill", "/trusted/skill/SKILL.md", "root-turn", metadata());
  assert.equal(result.authorized, false);
});

test("wrong name denies (exact identity required)", () => {
  const result = evaluateAuthorization(manifestWith(baseEntry), "canonical-library:trusted/skill/SKILL.md", "other-name", "/trusted/skill/SKILL.md", "root-turn", metadata());
  assert.equal(result.authorized, false);
});

test("wrong canonical path denies (exact identity required)", () => {
  const result = evaluateAuthorization(manifestWith(baseEntry), "canonical-library:trusted/skill/SKILL.md", "trusted-skill", "/other/skill/SKILL.md", "root-turn", metadata());
  assert.equal(result.authorized, false);
});

test("expired authorization denies", () => {
  const expired = createAuthorizationEntry(
    "canonical-library:trusted/skill/SKILL.md",
    "trusted-skill",
    "/trusted/skill/SKILL.md",
    ["root-turn"],
    "Test trusted skill",
  );
  expired.expiresAt = "2000-01-01T00:00:00Z";
  const result = evaluateAuthorization(manifestWith(expired), "canonical-library:trusted/skill/SKILL.md", "trusted-skill", "/trusted/skill/SKILL.md", "root-turn", metadata());
  assert.equal(result.authorized, false);
  assert.ok(result.reason.includes("expired"));
});

test("non-canonical-library source denies via live metadata", () => {
  const nonCanonical = { ...metadata(), source: "project" as const };
  const result = evaluateAuthorization(manifestWith(baseEntry), "canonical-library:trusted/skill/SKILL.md", "trusted-skill", "/trusted/skill/SKILL.md", "root-turn", nonCanonical);
  assert.equal(result.authorized, false);
});

test("disable-model-invocation denies via live metadata", () => {
  const disabled = { ...metadata(), disableModelInvocation: true };
  const result = evaluateAuthorization(manifestWith(baseEntry), "canonical-library:trusted/skill/SKILL.md", "trusted-skill", "/trusted/skill/SKILL.md", "root-turn", disabled);
  assert.equal(result.authorized, false);
});

test("manual-only native invocation denies via live metadata", () => {
  const manual = { ...metadata(), nativeInvocation: "manual-only" as const };
  const result = evaluateAuthorization(manifestWith(baseEntry), "canonical-library:trusted/skill/SKILL.md", "trusted-skill", "/trusted/skill/SKILL.md", "root-turn", manual);
  assert.equal(result.authorized, false);
});

test("validation rejects malformed manifest", () => {
  assert.equal(validateManifest(null), false);
  assert.equal(validateManifest({ version: 0, entries: [] }), false);
  assert.equal(validateManifest({ version: 1, entries: "not-an-array" }), false);
  assert.equal(validateManifest({ version: 1, entries: [{ id: "x" }] }), false);
});

test("upsert entry creates then replaces", () => {
  let manifest = createEmptyManifest();
  manifest = upsertEntry(manifest, baseEntry);
  assert.equal(manifest.entries.length, 1);

  const updated = createAuthorizationEntry(
    "canonical-library:trusted/skill/SKILL.md",
    "trusted-skill",
    "/trusted/skill/SKILL.md",
    ["root-turn"],
    "Updated",
  );
  manifest = upsertEntry(manifest, updated);
  assert.equal(manifest.entries.length, 1);
  assert.equal(manifest.entries[0].version, 2);
});

test("remove entry deletes by id", () => {
  let manifest = manifestWith(baseEntry);
  manifest = removeEntry(manifest, "canonical-library:trusted/skill/SKILL.md");
  assert.equal(manifest.entries.length, 0);
});

test("getAuthorizedSkillsForScope filters by scope and expiry", () => {
  const manifest = manifestWith(baseEntry);
  const authorized = getAuthorizedSkillsForScope(manifest, "root-turn");
  assert.equal(authorized.length, 1);
  const childAuth = getAuthorizedSkillsForScope(manifest, "child-subagent");
  assert.equal(childAuth.length, 1);
});
