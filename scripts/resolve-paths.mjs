#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { join } from "node:path";

const libraryRoot = "/Users/axelmrak/.agents/library";
const dirs = [
  "12-principles-of-animation", "anthropos", "architecture", "axel-planning",
  "axel-pr-standards", "axel-workflow", "baseline-ui", "branch-pr", "brandkit",
  "chained-pr", "cognitive-doc-design", "comment-writer", "create-auth-skill",
  "database-schema-design", "design-taste-frontend-v1", "drizzle",
  "frontend-slides", "full-output-enforcement", "geo-content-optimizer",
  "go-testing", "gpt-taste", "high-end-visual-design", "image-to-code",
  "imagegen-frontend-mobile", "imagegen-frontend-web", "industrial-brutalist-ui",
  "issue-creation", "judgment-day", "minimalist-ui", "nvim-context",
  "nvim-control", "nvim-read", "pwa-expert", "rdd-defect-workflow",
  "redesign-existing-projects", "security-best-practices", "skill-improver",
  "skill-registry", "stitch-design-taste", "systemic-issue-triage",
  "typescript-expert", "webapp-testing", "work-unit-commits"
];

for (const dir of dirs.sort()) {
  const p = join(libraryRoot, dir, "SKILL.md");
  console.log(`${dir} -> ${realpathSync(p)}`);
}
