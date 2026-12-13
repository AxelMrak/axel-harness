#!/usr/bin/env node
import { createSkillCatalog } from "../src/skills/catalog.ts";

const libraryRoot = "/Users/axelmrak/.agents/library";
const settingsExcluded = new Set([
  "neon-postgres", "steve-jobs-design-review", "docx", "feature-sliced-design",
  "lean-ux", "ios-hig-design", "google-tagmanager", "mercadopago", "indexing", "astro-framework"
]);

async function main() {
  const catalog = await createSkillCatalog({
    libraryRoot,
    nativeSkillPaths: [],
    policyExcludedPaths: [],
    policyExcludedNames: [],
    scopes: [{ id: "canonical-library", root: libraryRoot, kind: "package", trusted: true }],
  });

  const snapshot = catalog.snapshot();
  const allSkills = snapshot.skills;
  console.log("Total canonical-library skills:", allSkills.length);

  const excluded = allSkills.filter(s => settingsExcluded.has(s.name));
  console.log("Excluded by settings:", excluded.length, excluded.map(s => s.name));

  const notExcluded = allSkills.filter(s => !settingsExcluded.has(s.name));
  console.log("Not excluded:", notExcluded.length);

  // Eligible = not disabledModelInvocation, not manual-only, not-discovered or enabled
  const modelInvocable = notExcluded.filter(s => !s.disableModelInvocation && (s.nativeInvocation === "enabled" || s.nativeInvocation === "not-discovered"));
  console.log("Model-invocable (enabled or not-discovered, not excluded):", modelInvocable.length);

  // Separate enabled vs not-discovered
  const enabled = modelInvocable.filter(s => s.nativeInvocation === "enabled");
  const notDiscovered = modelInvocable.filter(s => s.nativeInvocation === "not-discovered");
  console.log("Enabled:", enabled.length);
  console.log("Not-discovered:", notDiscovered.length);

  // All 43 eligible candidates = modelInvocable that are not excluded
  // But we need to check invocationRestriction too: enabled => none, not-discovered => manual-only per catalog
  // The adapter requires invocationRestriction !== "none" for not-discovered => manual-only is OK for root-turn
  // Actually adapter checks: selected.invocationRestriction !== expectedRestriction where expectedRestriction for not-discovered is "manual-only"
  // So all modelInvocable with invocationRestriction "none" or "manual-only" are eligible

  const eligible = notExcluded.filter(s => !s.disableModelInvocation && s.nativeInvocation !== "manual-only");
  console.log("Eligible (not disabled, not manual-only native):", eligible.length);

  console.log("\n--- ALL ELIGIBLE CANDIDATES ---");
  for (const s of eligible.sort((a, b) => a.name.localeCompare(b.name))) {
    console.log(`${s.name} | ${s.nativeInvocation} | ${s.invocationRestriction} | ${s.canonicalPath} | ${s.description.slice(0, 60)}`);
  }

  catalog.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
