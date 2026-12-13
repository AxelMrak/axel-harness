import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createSkillRouter } from "../src/skills/router.ts";
import { normalizeTokens } from "../src/skills/retrieval.ts";
import type { SkillRouter } from "../src/skills/types.ts";

type EvaluationQuery = {
  id: string;
  split: "development" | "holdout";
  query: string;
  phase?: string;
  stack?: string[];
  expectedSkillNames: string[];
  expectedOutcome: "recommend" | "policy-blocked" | "abstain" | "ambiguous";
  excludedSkillNames?: string[];
  expectedInvocationRestriction?: string;
  requiredSource?: string;
  forbiddenPathSegment?: string;
  expectedDiagnostics?: string[];
  scopeFixture?: string;
};

type EvaluationFixture = {
  labeling: {
    heldOutPolicy: string;
  };
  queries: EvaluationQuery[];
};

type CaseResult = {
  id: string;
  expectedOutcome: string;
  actualOutcome: string;
  outcomeMatch: boolean;
  selectedSkill?: string;
  expectedNames: string[];
  namesAt5: string[];
  top1Expected: boolean | null;
  recallAt5: number | null;
  restrictionMatch: boolean;
  sourceMatch: boolean;
  forbiddenPathClear: boolean;
  diagnosticsMatch: boolean;
  queryMs: number;
  baselineNamesAt5: string[];
  baselineMs: number;
  candidateMetadataCharacters: number;
  topMatches: Array<{ name: string; score: number; matchedTerms: string[]; exactName: boolean }>;
};

const fixture = JSON.parse(readFileSync(new URL("./fixtures/queries.json", import.meta.url), "utf8")) as EvaluationFixture;
const libraryRoot = process.env.PI_HARNESS_SKILL_LIBRARY;
const searchScript = process.env.PI_HARNESS_SEARCH_SCRIPT;
if (!libraryRoot || !searchScript) {
  throw new Error("Set PI_HARNESS_SKILL_LIBRARY and PI_HARNESS_SEARCH_SCRIPT to run the comparison evaluation");
}
const resolvedLibraryRoot = resolve(libraryRoot);
const resolvedSearchScript = resolve(searchScript);
const BASELINE_QUERY_HIT_LIMIT = 1_000;

function requestedSplit(args: string[]): "development" | "holdout" {
  const splitIndex = args.indexOf("--split");
  const split = splitIndex >= 0 ? args[splitIndex + 1] : "development";
  if (split !== "development" && split !== "holdout") throw new Error("--split must be development or holdout");
  if (split === "holdout" && !args.includes("--ranking-frozen")) {
    throw new Error("Refusing held-out evaluation until ranking is frozen; pass --ranking-frozen after tuning is complete");
  }
  return split;
}

function parseBaselineNames(output: string, limit = BASELINE_QUERY_HIT_LIMIT): string[] {
  const names: string[] = [];
  for (const line of output.split(/\r?\n/u)) {
    if (!line || line.startsWith(" ")) continue;
    if (["no skill in ", "To use one now:", "For /skill:", "Keep its canonical content"].some((prefix) => line.startsWith(prefix))) continue;
    names.push(line.trim());
    if (names.length === limit) break;
  }
  return names;
}

function runSearchBaseline(query: string): { names: string[]; elapsedMs: number } {
  const started = performance.now();
  const matchCounts = new Map<string, number>();
  for (const term of new Set(normalizeTokens(query))) {
    const result = spawnSync("bash", [resolvedSearchScript, term, String(BASELINE_QUERY_HIT_LIMIT)], {
      cwd: resolvedLibraryRoot,
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        AXEL_SKILL_LIBRARY: resolvedLibraryRoot,
      },
    });
    if (result.error) throw new Error(`search.sh failed for query term ${term}: ${result.error.message}`);
    if (result.status !== 0) throw new Error(`search.sh exited ${result.status} for query term ${term}: ${result.stderr}`);
    for (const name of parseBaselineNames(result.stdout)) matchCounts.set(name, (matchCounts.get(name) ?? 0) + 1);
  }
  const names = [...matchCounts].sort(([leftName, leftCount], [rightName, rightCount]) =>
    rightCount - leftCount || leftName.localeCompare(rightName, "en"),
  ).slice(0, 5).map(([name]) => name);
  return { names, elapsedMs: performance.now() - started };
}

function percentile(values: number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1);
  return sorted[index] ?? 0;
}

function matchesExpectedNames(actual: string[], expected: string[]): number | null {
  if (expected.length === 0) return null;
  return expected.filter((name) => actual.includes(name)).length / expected.length;
}

function routeForQuery(
  query: EvaluationQuery,
  routers: { base: SkillRouter; excluded?: SkillRouter; untrusted?: SkillRouter },
): SkillRouter {
  if (query.scopeFixture) return routers.untrusted ?? routers.base;
  if (query.excludedSkillNames?.length) return routers.excluded ?? routers.base;
  return routers.base;
}

const split = requestedSplit(process.argv.slice(2));
const queries = fixture.queries.filter((query) => query.split === split);
if (queries.length === 0) throw new Error(`No queries labeled for split ${split}`);

const temporaryRoots: string[] = [];
const baseStartupStarted = performance.now();
const routers: { base: SkillRouter; excluded?: SkillRouter; untrusted?: SkillRouter } = {
  base: await createSkillRouter({ libraryRoot: resolvedLibraryRoot }),
};
const baseStartupMs = performance.now() - baseStartupStarted;
const additionalRouterStartupMs: number[] = [];
try {
  if (queries.some((query) => query.excludedSkillNames?.length)) {
    const excludedSkillNames = [...new Set(queries.flatMap((query) => query.excludedSkillNames ?? []))];
    const started = performance.now();
    routers.excluded = await createSkillRouter({ libraryRoot: resolvedLibraryRoot, policyExcludedNames: excludedSkillNames });
    additionalRouterStartupMs.push(performance.now() - started);
  }
  if (queries.some((query) => query.scopeFixture)) {
    const untrustedRoot = mkdtempSync(join(tmpdir(), "pi-harness-untrusted-eval-"));
    temporaryRoots.push(untrustedRoot);
    const sentinel = queries.find((query) => query.scopeFixture)?.scopeFixture ?? "untrusted-sentinel";
    const skillDirectory = join(untrustedRoot, sentinel);
    mkdirSync(skillDirectory, { recursive: true });
    writeFileSync(
      join(skillDirectory, "SKILL.md"),
      `---\nname: ${sentinel}\ndescription: Untrusted evaluation sentinel\n---\nMust not be scanned.\n`,
    );
    const started = performance.now();
    routers.untrusted = await createSkillRouter({
      libraryRoot: resolvedLibraryRoot,
      scopes: [{ id: "evaluation-untrusted", root: untrustedRoot, kind: "project", trusted: false }],
    });
    additionalRouterStartupMs.push(performance.now() - started);
  }

  const cases: CaseResult[] = [];
  for (const query of queries) {
    const router = routeForQuery(query, routers);
    const started = performance.now();
    const context = { limit: 5, ...(query.phase ? { phase: query.phase } : {}), ...(query.stack ? { stack: query.stack } : {}) };
    const result = router.recommend(query.query, context);
    const queryMs = performance.now() - started;
    const baseline = runSearchBaseline(query.query);
    const namesAt5 = result.candidates.map((candidate) => candidate.skill.name);
    const baselineNamesAt5 = baseline.names;
    const selectedSkill = result.selected?.skill;
    const top1Expected = query.expectedSkillNames.length === 0
      ? null
      : selectedSkill !== undefined && query.expectedSkillNames.includes(selectedSkill.name);
    const restrictionMatch = !query.expectedInvocationRestriction || result.selected?.invocationRestriction === query.expectedInvocationRestriction;
    const sourceMatch = !query.requiredSource || selectedSkill?.source === query.requiredSource;
    const forbiddenPathClear = !query.forbiddenPathSegment || result.candidates.every((candidate) =>
      !`${candidate.skill.filePath} ${candidate.skill.canonicalPath}`.includes(query.forbiddenPathSegment!),
    );
    const diagnosticsMatch = (query.expectedDiagnostics ?? []).every((code) =>
      router.discoverDiagnostics().some((diagnostic) => diagnostic.code === code),
    );
    cases.push({
      id: query.id,
      expectedOutcome: query.expectedOutcome,
      actualOutcome: result.decision,
      outcomeMatch: result.decision === query.expectedOutcome,
      ...(selectedSkill ? { selectedSkill: selectedSkill.name } : {}),
      expectedNames: query.expectedSkillNames,
      namesAt5,
      top1Expected,
      recallAt5: matchesExpectedNames(namesAt5, query.expectedSkillNames),
      restrictionMatch,
      sourceMatch,
      forbiddenPathClear,
      diagnosticsMatch,
      queryMs,
      baselineNamesAt5,
      baselineMs: baseline.elapsedMs,
      candidateMetadataCharacters: JSON.stringify(result.candidates.map((candidate) => ({
        name: candidate.skill.name,
        description: candidate.skill.description,
        score: candidate.score,
        matchedTerms: candidate.matchedTerms,
        invocationRestriction: candidate.invocationRestriction,
      }))).length,
      topMatches: result.candidates.map((candidate) => ({
        name: candidate.skill.name,
        score: candidate.score,
        matchedTerms: candidate.matchedTerms,
        exactName: candidate.exactName,
      })),
    });
  }

  const positives = cases.filter((result) => result.expectedOutcome === "recommend");
  const negatives = cases.filter((result) => result.expectedOutcome !== "recommend");
  const expectedNames = positives.reduce((sum, result) => sum + result.expectedNames.length, 0);
  const retrievedNames = positives.reduce((sum, result) => sum + result.expectedNames.filter((name) => result.namesAt5.includes(name)).length, 0);
  const baselineRetrievedNames = positives.reduce((sum, result) => sum + result.expectedNames.filter((name) => result.baselineNamesAt5.includes(name)).length, 0);
  const failedCases = cases.filter((result) =>
    !result.outcomeMatch || !result.restrictionMatch || !result.sourceMatch || !result.forbiddenPathClear || !result.diagnosticsMatch || result.top1Expected === false,
  );
  const baseStart = performance.now();
  const fullRefresh = await routers.base.refresh();
  const fullRefreshMs = performance.now() - baseStart;
  const refreshPath = routers.base.discover()[0]?.filePath;
  let incrementalRefreshMs = 0;
  let incrementalProcessedFiles = 0;
  if (refreshPath) {
    const incrementalStart = performance.now();
    const incremental = await routers.base.refreshPath(refreshPath);
    incrementalRefreshMs = performance.now() - incrementalStart;
    incrementalProcessedFiles = incremental.processedFiles;
  }

  const report = {
    split,
    queryCount: cases.length,
    routeOutcomeAccuracy: cases.filter((result) => result.outcomeMatch).length / cases.length,
    positiveTop1Accuracy: positives.length === 0 ? null : positives.filter((result) => result.top1Expected).length / positives.length,
    expectedNameRecallAt5: expectedNames === 0 ? null : retrievedNames / expectedNames,
    baselineExpectedNameRecallAt5: expectedNames === 0 ? null : baselineRetrievedNames / expectedNames,
    nonRecommendationOutcomeAccuracy: negatives.length === 0 ? null : negatives.filter((result) => result.outcomeMatch).length / negatives.length,
    failedCaseIds: failedCases.map((result) => result.id),
    latencyMs: {
      baseRouterStartup: baseStartupMs,
      additionalRouterStartup: additionalRouterStartupMs,
      queryP50: percentile(cases.map((result) => result.queryMs), 0.5),
      queryP95: percentile(cases.map((result) => result.queryMs), 0.95),
      baselineSearchP50: percentile(cases.map((result) => result.baselineMs), 0.5),
      baselineSearchP95: percentile(cases.map((result) => result.baselineMs), 0.95),
      fullRefresh: fullRefreshMs,
      fullRefreshProcessedFiles: fullRefresh.processedFiles,
      incrementalRefresh: incrementalRefreshMs,
      incrementalRefreshProcessedFiles: incrementalProcessedFiles,
    },
    overhead: {
      modelCalls: 0,
      promptInjectionCharacters: 0,
      meanCandidateMetadataCharacters: cases.reduce((sum, result) => sum + result.candidateMetadataCharacters, 0) / cases.length,
    },
    cases: cases.map((result) => ({
      id: result.id,
      expectedOutcome: result.expectedOutcome,
      actualOutcome: result.actualOutcome,
      outcomeMatch: result.outcomeMatch,
      selectedSkill: result.selectedSkill,
      expectedNames: result.expectedNames,
      namesAt5: result.namesAt5,
      top1Expected: result.top1Expected,
      recallAt5: result.recallAt5,
      baselineNamesAt5: result.baselineNamesAt5,
      diagnosticsMatch: result.diagnosticsMatch,
    })),
    failedCases,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (failedCases.length > 0) process.exitCode = 1;
} finally {
  routers.base.close();
  routers.excluded?.close();
  routers.untrusted?.close();
  for (const root of temporaryRoots) rmSync(root, { recursive: true, force: true });
}
