import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

type EvaluationQuery = {
  id: string;
  split: "development" | "holdout";
  query: string;
  language: "en" | "es";
  phase?: string;
  stack?: string[];
  expectedSkillNames: string[];
  expectedOutcome: "recommend" | "policy-blocked" | "abstain" | "ambiguous";
  excludedSkillNames?: string[];
  expectedInvocationRestriction?: string;
  requiredSource?: string;
  forbiddenPathSegment?: string;
  scopeFixture?: string;
  expectedDiagnostics?: string[];
};

type EvaluationFixture = {
  labeling: {
    method: string;
    developmentCount: number;
    heldOutCount: number;
    heldOutPolicy: string;
  };
  queries: EvaluationQuery[];
};

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/queries.json", import.meta.url), "utf8"),
) as EvaluationFixture;
test("evaluation labels are fixed before ranking implementation", () => {
  assert.match(fixture.labeling.method, /Manually labeled/);
  assert.equal(fixture.labeling.developmentCount, 28);
  assert.equal(fixture.labeling.heldOutCount, 12);
  assert.match(fixture.labeling.heldOutPolicy, /Do not use held-out queries/);
  assert.equal(fixture.queries.length, 40);
  assert.equal(fixture.queries.filter((query) => query.split === "development").length, 28);
  assert.equal(fixture.queries.filter((query) => query.split === "holdout").length, 12);

  const ids = fixture.queries.map((query) => query.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const query of fixture.queries) {
    assert.ok(query.query.trim().length > 0, `Empty query: ${query.id}`);
    assert.ok(["en", "es"].includes(query.language), `Unsupported language: ${query.id}`);
    for (const name of [...query.expectedSkillNames, ...(query.excludedSkillNames ?? [])]) {
      assert.ok(name.trim().length > 0, `Empty labeled skill name in ${query.id}`);
    }
  }
});

test("labels cover manual-only, policy-excluded, quarantine, untrusted, and abstention cases", () => {
  const byId = new Map(fixture.queries.map((query) => [query.id, query] as const));
  const getQuery = (id: string): EvaluationQuery => {
    const query = byId.get(id);
    if (!query) throw new Error(`Missing evaluation query: ${id}`);
    return query;
  };
  assert.equal(getQuery("q31").expectedInvocationRestriction, "manual-only");
  assert.equal(getQuery("q32").expectedOutcome, "policy-blocked");
  assert.equal(getQuery("q33").requiredSource, "canonical-library");
  assert.equal(getQuery("q33").forbiddenPathSegment, "quarantine");
  assert.equal(getQuery("q34").expectedOutcome, "abstain");
  assert.ok(getQuery("q34").expectedDiagnostics?.includes("untrusted-scope"));
  assert.equal(getQuery("q40").expectedOutcome, "ambiguous");
  assert.ok(fixture.queries.some((query) => query.expectedOutcome === "abstain"));
});
