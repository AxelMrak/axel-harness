import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const libraryRoot = "/Users/axelmrak/.agents/library";
const globallyAdvertised = new Set([
  "axel-git-standards", "brainstorming", "clean-code-principles", "orquesta",
  "skill-library", "solid-principles", "systematic-debugging", "testing-strategy",
  "verification-before-completion", "workspace-memory", "writing-plans"
]);
const settingsExcluded = new Set([
  "astro-framework", "docx", "feature-sliced-design", "google-tagmanager",
  "indexing", "ios-hig-design", "lean-ux", "mercadopago", "neon-postgres",
  "steve-jobs-design-review"
]);

function parseFrontmatter(filePath) {
  try {
    const text = readFileSync(filePath, "utf8");
    const match = text.match(/^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)(.*)$/s);
    if (!match) return null;
    const raw = match[1];
    const data = {};
    for (const line of raw.split(/\n/)) {
      const idx = line.indexOf(":");
      if (idx < 0) continue;
      const key = line.slice(0, idx).trim();
      let val = line.slice(idx + 1).trim();
      if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
      else if (val === "true") val = true;
      else if (val === "false") val = false;
      data[key] = val;
    }
    return {
      name: data.name,
      description: data.description,
      disableModelInvocation: data["disable-model-invocation"],
    };
  } catch {
    return null;
  }
}

const dirs = readdirSync(libraryRoot, { withFileTypes: true })
  .filter(d => d.isDirectory() && d.name !== "_shared" && d.name !== "node_modules" && d.name !== ".git")
  .map(d => d.name)
  .sort();

const eligible = [];
for (const dir of dirs) {
  if (globallyAdvertised.has(dir) || settingsExcluded.has(dir)) continue;
  const meta = parseFrontmatter(join(libraryRoot, dir, "SKILL.md"));
  if (!meta) continue;
  if (meta.disableModelInvocation === true) continue;
  eligible.push({ dir, name: meta.name || dir, description: meta.description || "" });
}

console.log(`Eligible candidates: ${eligible.length}\n`);
for (const e of eligible) {
  console.log(`### ${e.dir}`);
  console.log(`- **ID:** canonical-library:${e.dir}/SKILL.md`);
  console.log(`- **Name:** ${e.name}`);
  console.log(`- **Path:** ${join(libraryRoot, e.dir, "SKILL.md")}`);
  console.log(`- **Purpose:** ${e.description}`);
  console.log("");
}
