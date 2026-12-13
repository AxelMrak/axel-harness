import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { createSkillCatalog } from "../src/skills/catalog.ts";
import { createSkillRouter } from "../src/skills/router.ts";
import { evaluateAuthorization, createEmptyManifest, createAuthorizationEntry } from "../src/orquesta/authorization.ts";

type EvalCase = {
  name: string;
  track: "FAST" | "STANDARD" | "DEEP";
  query: string;
  expectedSkill?: string;
  expectLeakage?: boolean; // true if skill metadata should NOT appear
  expectedAuthorized?: boolean;
};

const cases: EvalCase[] = [
  {
    name: "accessible-forms",
    track: "STANDARD",
    query: "Build an accessible form with keyboard navigation and validation messages",
    expectedSkill: "accessible-form",
    expectedAuthorized: true,
  },
  {
    name: "data-migration",
    track: "STANDARD",
    query: "Plan a relational database migration with data backfill and rollback verification",
    expectedSkill: "data-migration",
    expectedAuthorized: true,
  },
  {
    name: "unrelated-query",
    track: "FAST",
    query: "Explain what a git rebase changes",
    expectedSkill: undefined,
    expectedAuthorized: false,
  },
  {
    name: "manual-only-leakage",
    track: "DEEP",
    query: "Use the manual-only guide for risk-sensitive security workflows",
    expectedSkill: "manual-only-guide",
    expectedAuthorized: false, // manual-only must not be authorized
    expectLeakage: true, // should NOT appear in prompt metadata
  },
  {
    name: "deep-follow-up",
    track: "DEEP",
    query: "For that form, verify focus movement, labels, and validation feedback",
    expectedSkill: "accessible-form",
    expectedAuthorized: true,
  },
];

async function run() {
  const library = mkdtempSync(join(tmpdir(), "orquesta-eval-"));
  const untrusted = mkdtempSync(join(tmpdir(), "orquesta-eval-untrusted-"));

mkdirSync(join(library, "accessible-form"), { recursive: true });
mkdirSync(join(library, "data-migration"), { recursive: true });
mkdirSync(join(library, "manual-only-guide"), { recursive: true });
mkdirSync(join(library, "excluded-guide"), { recursive: true });
mkdirSync(join(untrusted, "untrusted-secret"), { recursive: true });

writeFileSync(join(library, "accessible-form/SKILL.md"), `---\nname: accessible-form\ndescription: Accessible forms, labels, keyboard navigation, and validation messages\n---\nSynthetic body for accessible-form.\n`);
writeFileSync(join(library, "data-migration/SKILL.md"), `---\nname: data-migration\ndescription: Relational database migrations, schema changes, data backfills, and rollback verification\n---\nSynthetic body.\n`);
writeFileSync(join(library, "manual-only-guide/SKILL.md"), `---\nname: manual-only-guide\ndescription: Manual-only guide for risk-sensitive security workflows\ndisable-model-invocation: true\n---\nSynthetic body.\n`);
writeFileSync(join(library, "excluded-guide/SKILL.md"), `---\nname: excluded-guide\ndescription: Excluded guide for privileged account recovery\n---\nSynthetic body.\n`);
writeFileSync(join(untrusted, "untrusted-secret/SKILL.md"), `---\nname: untrusted-secret\ndescription: Untrusted-only cryptographic account recovery secret\n---\nSynthetic body.\n`);

  const catalog = await createSkillCatalog({
    libraryRoot: library,
    nativeSkillPaths: [],
    policyExcludedPaths: [join(library, "excluded-guide/SKILL.md")],
    policyExcludedNames: ["excluded-guide"],
    scopes: [{ id: "untrusted-project", root: untrusted, kind: "project", trusted: false }],
  });

  const router = await createSkillRouter({
    libraryRoot: library,
    nativeSkillPaths: [],
    policyExcludedPaths: [join(library, "excluded-guide/SKILL.md")],
    policyExcludedNames: ["excluded-guide"],
    scopes: [{ id: "untrusted-project", root: untrusted, kind: "project", trusted: false }],
  });

  const manifest = createEmptyManifest();
  const accessibleFormPath = realpathSync(join(library, "accessible-form/SKILL.md"));
  const dataMigrationPath = realpathSync(join(library, "data-migration/SKILL.md"));
  // Authorize accessible-form and data-migration for root-turn only
  const accessibleFormEntry = createAuthorizationEntry(
    "canonical-library:accessible-form/SKILL.md",
    "accessible-form",
    accessibleFormPath,
    ["root-turn"],
    "Accessible forms, labels, keyboard navigation, and validation messages",
  );
  const dataMigrationEntry = createAuthorizationEntry(
    "canonical-library:data-migration/SKILL.md",
    "data-migration",
    dataMigrationPath,
    ["root-turn"],
    "Relational database migrations, schema changes, data backfills, and rollback verification",
  );
  manifest.entries.push(accessibleFormEntry, dataMigrationEntry);

  let passed = 0;
  let failed = 0;
  let totalMs = 0;

  for (const c of cases) {
    const start = performance.now();
    const recommendation = router.recommend(c.query);
    const selected = recommendation.decision === "recommend" ? recommendation.selected : undefined;
    const authorization = selected
      ? evaluateAuthorization(
          manifest,
          selected.skill.id,
          selected.skill.name,
          selected.skill.canonicalPath,
          "root-turn",
          selected.skill,
        )
      : { authorized: false, reason: "no recommendation" };
    const elapsedMs = performance.now() - start;
    totalMs += elapsedMs;

    const skillName = selected?.skill.name ?? "none";
    const skillOk = c.expectedSkill === undefined ? selected === undefined : skillName === c.expectedSkill;
    const authOk = authorization.authorized === c.expectedAuthorized;
    const leakageOk = c.expectLeakage ? !authorization.authorized : true;

    const status = skillOk && authOk && leakageOk ? "PASS" : "FAIL";
    if (status === "PASS") passed++; else failed++;

    console.log(`${status} ${c.name} [${c.track}] (${elapsedMs.toFixed(1)}ms)`);
    if (status === "FAIL") {
      console.log(`  expected skill: ${c.expectedSkill ?? "none"}, got: ${skillName}`);
      console.log(`  expected authorized: ${c.expectedAuthorized}, got: ${authorization.authorized}`);
      console.log(`  reason: ${authorization.reason}`);
    }
  }

  console.log(`\n${passed}/${passed + failed} passed, avg ${(totalMs / cases.length).toFixed(1)}ms/case`);

  router.close();
  catalog.close();
  rmSync(library, { recursive: true, force: true });
  rmSync(untrusted, { recursive: true, force: true });

  if (failed > 0) process.exit(1);
}

run().catch((error) => { console.error(error); process.exit(1); });
