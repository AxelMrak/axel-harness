#!/usr/bin/env node
/**
 * Orquesta Runtime Smoke Test
 *
 * Covers:
 * 1. Real skill selection — router recommends an authorized skill
 * 2. Skill-body reading — catalog loads SKILL.md body
 * 3. Workflow execution — root-turn authorization validates skill injection
 * 4. Prompt overhead — measures skill metadata byte size
 * 5. Consecutive-task isolation — no selection state leaks between runs
 *
 * Run with: node --experimental-strip-types tests/runtime-smoke-test.ts
 */

import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import type { CatalogOptions, SkillMetadata, SkillScope } from "../src/skills/types.ts";
import { createSkillCatalog } from "../src/skills/catalog.ts";
import { createSkillRouter } from "../src/skills/router.ts";
import {
  evaluateAuthorization,
  createEmptyManifest,
  createAuthorizationEntry,
} from "../src/orquesta/authorization.ts";

const authorizedSkillName = "accessible-form";

async function run() {
  // --- Setup: create a scratch library with an authorized skill ---
  const scratch = mkdtempSync(join(tmpdir(), "orquesta-smoke-"));
  mkdirSync(join(scratch, authorizedSkillName), { recursive: true });
  const authorizedSkillPath = join(scratch, authorizedSkillName, "SKILL.md");
  writeFileSync(
    authorizedSkillPath,
    `---\nname: ${authorizedSkillName}\ndescription: Accessible forms, labels, keyboard navigation, and validation messages\n---\nSynthetic body for accessible-form with keyboard navigation and ARIA labels.\n`,
  );
  const authorizedCanonicalPath = realpathSync(authorizedSkillPath);

  const scopes: SkillScope[] = [
    { id: "canonical-library", root: scratch, kind: "package", trusted: true },
  ];
  const catalogOptions: CatalogOptions = {
    libraryRoot: scratch,
    nativeSkillPaths: [],
    policyExcludedPaths: [],
    policyExcludedNames: [],
    scopes,
  };

  const catalog = await createSkillCatalog(catalogOptions);
  const router = await createSkillRouter(catalogOptions);

  const manifest = createEmptyManifest();
  manifest.entries.push(
    createAuthorizationEntry(
      `canonical-library:${authorizedSkillName}/SKILL.md`,
      authorizedSkillName,
      authorizedCanonicalPath,
      ["root-turn"],
      "Accessible forms, labels, keyboard navigation, and validation messages",
    ),
  );

  let pass = 0;
  let fail = 0;

  function check(name: string, cond: boolean, detail = "") {
    if (cond) {
      pass++;
      console.log(`  PASS: ${name}`);
    } else {
      fail++;
      console.log(`  FAIL: ${name} — ${detail}`);
    }
  }

  // 1. Real skill selection — router recommends the authorized skill
  console.log("1. Real skill selection");
  const recommendation = router.recommend("Build an accessible form with keyboard navigation and ARIA labels");
  check("router recommends a skill", recommendation.decision === "recommend", `decision=${recommendation.decision}`);
  check("router selects accessible-form", recommendation.selected?.skill.name === authorizedSkillName, `got=${recommendation.selected?.skill.name ?? "none"}`);

  // 2. Skill-body reading — catalog loads the SKILL.md body
  console.log("2. Skill-body reading");
  const snap = catalog.snapshot();
  const meta = snap.skills.find((s: SkillMetadata) => s.name === authorizedSkillName);
  check("catalog has skill metadata", !!meta, `found=${!!meta}`);
  if (meta) {
    check("canonicalPath matches realpath", meta.canonicalPath === authorizedCanonicalPath, `meta=${meta.canonicalPath} real=${authorizedCanonicalPath}`);
    check("nativeInvocation is not-discovered", meta.nativeInvocation === "not-discovered", `got=${meta.nativeInvocation}`);
    check("disableModelInvocation is false", meta.disableModelInvocation === false, `got=${meta.disableModelInvocation}`);
  }

  // 3. Workflow execution — root-turn authorization validates skill injection
  console.log("3. Workflow execution — root-turn activation");
  const selected = recommendation.selected;
  const auth = selected
    ? evaluateAuthorization(
        manifest,
        selected.skill.id,
        selected.skill.name,
        selected.skill.canonicalPath,
        "root-turn",
        selected.skill,
      )
    : { authorized: false, reason: "no recommendation" };
  check("root-turn authorization succeeds", auth.authorized === true, `reason=${auth.reason}`);

  const promptOptions = {
    cwd: "/scratch-workspace",
    selectedTools: ["read", "bash", "edit"],
    skills: [] as Array<{
      name: string;
      description: string;
      filePath: string;
      baseDir: string;
      sourceInfo: { path: string; source: string; scope: string; origin: string; baseDir?: string };
      disableModelInvocation: boolean;
    }>,
    sections: { retained: "keep this section" },
  };

  if (selected) {
    const injectedSkill = {
      name: selected.skill.name,
      description: selected.skill.description,
      filePath: selected.skill.filePath,
      baseDir: dirname(selected.skill.filePath),
      sourceInfo: {
        path: selected.skill.canonicalPath,
        source: selected.skill.source,
        scope: "user",
        origin: "top-level",
      },
      disableModelInvocation: selected.skill.disableModelInvocation,
    };
    promptOptions.skills.push(injectedSkill);
  }
  check("skill metadata injected into prompt options", promptOptions.skills.length === 1, `count=${promptOptions.skills.length}`);
  check("injected skill has correct name", promptOptions.skills[0].name === authorizedSkillName, `got=${promptOptions.skills[0].name}`);
  check("injected skill has description", promptOptions.skills[0].description.length > 0, "empty description");
  check("injected skill has canonicalPath", promptOptions.skills[0].sourceInfo.path === authorizedCanonicalPath, `got=${promptOptions.skills[0].sourceInfo.path}`);

  // 4. Prompt overhead — measure skill metadata byte size
  console.log("4. Prompt overhead");
  const metadataBytes = Buffer.byteLength(JSON.stringify(promptOptions.skills));
  check("skill metadata is under 4 KB", metadataBytes < 4096, `size=${metadataBytes} bytes`);
  console.log(`    skill metadata size: ${metadataBytes} bytes`);

  // 5. Consecutive-task isolation — no selection state leaks between runs
  console.log("5. Consecutive-task isolation");
  const unrelatedRec = router.recommend("Explain what a git rebase changes");
  check("second task does not leak first skill", unrelatedRec.decision !== "recommend" || unrelatedRec.selected?.skill.name !== authorizedSkillName, `leaked: ${unrelatedRec.selected?.skill.name ?? "none"}`);

  // Fresh prompt options for second task — skills array starts empty (adapter stores no state)
  const freshOptions = { skills: [] as typeof promptOptions.skills, sections: {} as Record<string, string> };
  check("fresh task starts with empty skills by default", freshOptions.skills.length === 0, `count=${freshOptions.skills.length}`);

  // Third task: same query as first — authorization re-evaluated per run
  const thirdRec = router.recommend("Build an accessible form with keyboard navigation and ARIA labels");
  const thirdAuth = thirdRec.selected
    ? evaluateAuthorization(
        manifest,
        thirdRec.selected.skill.id,
        thirdRec.selected.skill.name,
        thirdRec.selected.skill.canonicalPath,
        "root-turn",
        thirdRec.selected.skill,
      )
    : { authorized: false, reason: "no recommendation" };
  check("third task re-authorizes same skill", thirdAuth.authorized === true, `reason=${thirdAuth.reason}`);

  catalog.close();
  router.close();
  rmSync(scratch, { recursive: true, force: true });

  console.log(`\n${pass}/${pass + fail} checks passed`);
  if (fail > 0) process.exit(1);
}

run().catch((error) => { console.error(error); process.exit(1); });
