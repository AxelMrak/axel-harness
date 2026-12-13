import assert from "node:assert/strict";
import test from "node:test";
import { createBm25Index, expandQueryTokens, normalizeTokens } from "../src/skills/retrieval.ts";
import type { SkillMetadata } from "../src/skills/types.ts";

function skill(
  name: string,
  description: string,
  options: { aliases?: string[]; tags?: string[]; id?: string } = {},
): SkillMetadata {
  return {
    id: options.id ?? name,
    name,
    description,
    aliases: options.aliases ?? [],
    tags: options.tags ?? [],
    filePath: `/authorized/${name}/SKILL.md`,
    canonicalPath: `/authorized/${name}/SKILL.md`,
    scopeId: "canonical-library",
    source: "canonical-library",
    disableModelInvocation: true,
    nativeInvocation: "manual-only",
    invocationRestriction: "manual-only",
  };
}

test("normalizes accents and expands English and Spanish aliases", () => {
  assert.deepEqual(normalizeTokens("autenticación, rendimiento y accesibilidad"), [
    "autenticacion",
    "rendimiento",
    "accesibilidad",
  ]);
  const expanded = new Set(expandQueryTokens("autenticación y a11y"));
  assert.ok(expanded.has("authentication"));
  assert.ok(expanded.has("auth"));
  assert.ok(expanded.has("accessibility"));
  assert.ok(expanded.has("wcag"));
});

test("ranks cross-language and metadata-alias matches deterministically", () => {
  const auth = skill("better-auth-security", "Protect authentication sessions with security controls and rate limits", {
    tags: ["security", "sessions"],
  });
  const motion = skill("motion-principles", "A general guide to animation craft", { aliases: ["motion craft"] });
  const index = createBm25Index([auth, motion]);

  const spanish = index.search("Mejora la autenticación de sesión y los límites");
  assert.equal(spanish[0]?.skill.name, "better-auth-security");
  const alias = index.search("motion craft");
  assert.equal(alias[0]?.skill.name, "motion-principles");
  assert.deepEqual(index.search("Tell me a duck joke"), []);
});

test("exact skill-name queries outrank broad lexical matches", () => {
  const index = createBm25Index([
    skill("systematic-debugging", "Find the root cause of unexpected behavior"),
    skill("debugging", "Troubleshoot application errors"),
  ]);
  const hits = index.search("I need the skill systematic-debugging");
  assert.equal(hits[0]?.skill.name, "systematic-debugging");
  assert.equal(hits[0]?.exactName, true);
});

test("does not treat a one-word stack mention as an exact skill-name query", () => {
  const general = skill("supabase", "A managed database platform");
  const postgres = skill("supabase-postgres-best-practices", "Supabase Postgres RLS and index guidance");
  const index = createBm25Index([general, postgres]);

  const taskHits = index.search("Configure RLS and indexes for Supabase Postgres");
  assert.equal(taskHits[0]?.skill.name, "supabase-postgres-best-practices");
  assert.equal(taskHits.find((hit) => hit.skill.name === "supabase")?.exactName, false);
  assert.equal(index.search("supabase")[0]?.exactName, true);
});

test("weights direct query evidence above expanded synonym-only evidence", () => {
  const index = createBm25Index([
    skill("a-auth", "Short auth alias guide"),
    skill("z-authentication", "Short authentication guide"),
  ]);

  assert.equal(index.search("authentication")[0]?.skill.name, "z-authentication");
});

test("recognizes test-first phrasing as strong test-driven-development intent", () => {
  const index = createBm25Index([
    skill("testing-strategy", "Design test strategy, coverage plans, and regression test architecture"),
    skill("test-driven-development", "Use when implementing a feature or bugfix before writing implementation code"),
  ]);

  assert.equal(index.search("Implement this bug fix test-first with a focused regression test")[0]?.skill.name, "test-driven-development");
});

test("recognizes A/B testing as stronger intent than generic test planning", () => {
  const index = createBm25Index([
    skill("testing-strategy", "Plan sample size and stopping rules for a test"),
    skill("ab-testing", "Plan an A/B experiment with sample size and pricing stopping rules"),
  ]);

  assert.equal(index.search("Plan an A/B test for pricing with sample size and stopping rules")[0]?.skill.name, "ab-testing");
});

test("a design phase favors Swiss visual-system guidance over generic copy overlap", () => {
  const index = createBm25Index([
    skill("copywriting", "Write direct copy for SaaS landing pages"),
    skill("interface-design", "Design polished interfaces for SaaS products. Not for landing pages, campaigns, or brand sites."),
    skill("swiss-design", "Swiss design style systems with grid-based typography and generous layout"),
    skill("design-taste-frontend", "Landing pages with distinctive frontend design direction"),
  ]);

  assert.equal(index.search("Diseña una landing SaaS con estética suiza y copy directo", { phase: "design" })[0]?.skill.name, "swiss-design");
});

test("Spanish security-risk wording prioritizes hardening guidance over password-reset guidance", () => {
  const index = createBm25Index([
    skill("email-and-password-best-practices", "Configure email verification and password reset for Better Auth"),
    skill("better-auth-security-best-practices", "Configure rate limiting, secure sessions, trusted origins, harden deployments, and audit logging for Better Auth"),
  ]);

  assert.equal(index.search("Verifica el flujo de recuperación de contraseña de Better Auth contra riesgos de seguridad", { phase: "verify" })[0]?.skill.name, "better-auth-security-best-practices");
});

test("optional stack and workflow phase signals boost matching skills", () => {
  const index = createBm25Index([
    skill("react-review", "Review code", { tags: ["React"] }),
    skill("python-review", "Review code", { tags: ["Python"] }),
    skill("security-a-research", "Security requirements for controls", { tags: ["research"] }),
    skill("security-z-implementation", "Security requirements for controls", { tags: ["implement"] }),
  ]);

  const stackHits = index.search("review code", { stack: ["React"] });
  assert.equal(stackHits[0]?.skill.name, "react-review");
  const phaseHits = index.search("security requirements", { phase: "implement" });
  assert.equal(phaseHits[0]?.skill.name, "security-z-implementation");
});

test("bounds results to five and sorts ties deterministically", () => {
  const skills = Array.from({ length: 9 }, (_, index) =>
    skill(`skill-${String(index).padStart(2, "0")}`, "Accessibility review and keyboard support", { tags: ["accessibility"] }),
  );
  const index = createBm25Index(skills);
  const first = index.search("accessibility keyboard", { limit: 99 });
  const second = index.search("accessibility keyboard", { limit: 99 });
  assert.equal(first.length, 5);
  assert.deepEqual(first.map((hit) => hit.skill.id), second.map((hit) => hit.skill.id));
  assert.deepEqual(first.map((hit) => hit.skill.name), ["skill-00", "skill-01", "skill-02", "skill-03", "skill-04"]);
});

test("updates and removes one document without rebuilding from external storage", () => {
  const index = createBm25Index([skill("existing", "A stable catalog entry")]);
  assert.deepEqual(index.search("incremental token"), []);
  index.upsert(skill("existing", "A stable catalog entry with incremental token"));
  assert.equal(index.search("incremental token")[0]?.skill.name, "existing");
  index.remove("existing");
  assert.deepEqual(index.search("incremental token"), []);
});
