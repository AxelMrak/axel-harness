import { createSkillCatalog } from "./catalog.ts";
import { createBm25Index, expandQueryTokens, normalizeTokens } from "./retrieval.ts";
import type {
  CatalogChangeSet,
  CatalogOptions,
  RetrievalContext,
  RetrievalHit,
  SkillMetadata,
  SkillRecommendation,
  SkillRecommendationResult,
  SkillResolution,
  SkillRouter,
} from "./types.ts";

const MIN_QUERY_TOKENS = 3;
const MIN_MATCHED_CONCEPTS = 2;
const MIN_RECOMMENDATION_SCORE = 0.8;

function hasPhrase(queryTokens: string[], phrase: string): boolean {
  const phraseTokens = normalizeTokens(phrase);
  if (phraseTokens.length === 0 || phraseTokens.length > queryTokens.length) return false;
  return queryTokens.some((_, start) => phraseTokens.every((token, offset) => queryTokens[start + offset] === token));
}

function skillTerms(skill: SkillMetadata): Set<string> {
  return new Set(normalizeTokens([skill.name, skill.description, ...skill.aliases, ...skill.tags].join(" ")));
}

function matchedConceptCount(skill: SkillMetadata, queryTokens: string[]): number {
  const terms = skillTerms(skill);
  return queryTokens.filter((token) => expandQueryTokens(token).some((expanded) => terms.has(expanded))).length;
}

function makeCandidate(
  hit: RetrievalHit,
  duplicateNames: Set<string>,
): SkillRecommendation {
  return {
    ...hit,
    invocationRestriction: hit.skill.invocationRestriction,
    activationStatus: "not-activated",
    duplicateName: duplicateNames.has(hit.skill.name.toLocaleLowerCase("en-US")),
  };
}

function emptyResult(
  decision: SkillRecommendationResult["decision"],
  reason: string,
  blockedSkillNames?: string[],
): SkillRecommendationResult {
  return {
    decision,
    candidates: [],
    activationStatus: "not-activated",
    reason,
    ...(blockedSkillNames ? { blockedSkillNames } : {}),
  };
}

function changedIndex(
  index: ReturnType<typeof createBm25Index>,
  changes: CatalogChangeSet,
): void {
  for (const id of changes.removedIds) index.remove(id);
  for (const skill of changes.upserted) index.upsert(skill);
}

export async function createSkillRouter(options: CatalogOptions): Promise<SkillRouter> {
  const catalog = await createSkillCatalog(options);
  const index = createBm25Index(catalog.snapshot().skills);
  const unsubscribe = catalog.subscribe((changes) => changedIndex(index, changes));

  return {
    discover() {
      return catalog.snapshot().skills;
    },
    discoverDiagnostics() {
      return catalog.snapshot().diagnostics;
    },
    recommend(query: string, context: RetrievalContext = {}): SkillRecommendationResult {
      const queryTokens = normalizeTokens(query);
      const snapshot = catalog.snapshot();
      const blockedSkillNames = snapshot.blockedSkillNames.filter((name) => hasPhrase(queryTokens, name));
      if (blockedSkillNames.length > 0) {
        return emptyResult("policy-blocked", "The query names a skill excluded by explicit policy", blockedSkillNames);
      }

      const hits = index.search(query, { ...context, limit: 5 });
      const duplicateNames = new Set(snapshot.nameCollisions.map((collision) => collision.name.toLocaleLowerCase("en-US")));
      const candidates = hits.map((hit) => makeCandidate(hit, duplicateNames));
      const exactNameHit = candidates.find((candidate) => candidate.exactName);
      const duplicateMatch = candidates.find(
        (candidate) => candidate.duplicateName && hasPhrase(queryTokens, candidate.skill.name),
      );
      if (duplicateMatch) {
        return {
          decision: "ambiguous",
          candidates,
          activationStatus: "not-activated",
          reason: "Multiple authorized sources define this skill name; no source was selected",
        };
      }

      const minimumTokens = context.stack?.length || context.phase ? MIN_QUERY_TOKENS - 1 : MIN_QUERY_TOKENS;
      if (!exactNameHit && queryTokens.length < minimumTokens) {
        if (candidates.length === 0) return emptyResult("abstain", "No authorized skill matched the query");
        return {
          decision: "ambiguous",
          candidates,
          activationStatus: "not-activated",
          reason: "The request has too little task-specific detail to choose a skill",
        };
      }

      const selected = candidates[0];
      if (!selected) return emptyResult("abstain", "No authorized skill matched the query");
      if (!selected.exactName && selected.score < MIN_RECOMMENDATION_SCORE) {
        return emptyResult("abstain", "The lexical match was too weak to recommend");
      }
      const contextualMinimum = context.stack?.length || context.phase ? 1 : MIN_MATCHED_CONCEPTS;
      if (!selected.exactName && matchedConceptCount(selected.skill, queryTokens) < contextualMinimum) {
        return emptyResult("abstain", "The lexical match was too weak to recommend");
      }

      return {
        decision: "recommend",
        candidates,
        selected,
        activationStatus: "not-activated",
        reason: selected.exactName ? "Exact skill-name match" : "Deterministic lexical match",
      };
    },
    resolve(skillId: string): SkillResolution {
      const snapshot = catalog.snapshot();
      const skill = snapshot.skills.find((candidate) => candidate.id === skillId);
      if (!skill) {
        const blocked = snapshot.blockedSkillNames.find((name) => name === skillId);
        return {
          status: blocked ? "policy-blocked" : "not-found",
          activationStatus: "not-activated",
          reason: blocked ? "Skill is excluded by explicit policy" : "Skill id is not in the authorized catalog",
        };
      }
      const collision = snapshot.nameCollisions.some((entry) => entry.skillIds.includes(skill.id));
      if (collision) {
        return {
          status: "ambiguous",
          skill,
          invocationRestriction: skill.invocationRestriction,
          activationStatus: "not-activated",
          reason: "A duplicate skill name prevents canonical path selection",
        };
      }
      const manualOnly = skill.invocationRestriction === "manual-only";
      return {
        status: manualOnly ? "manual-only" : "resolved",
        skill,
        canonicalPath: skill.canonicalPath,
        invocationRestriction: skill.invocationRestriction,
        activationStatus: "not-activated",
        reason: manualOnly ? "Path resolved; explicit activation policy is still required" : "Path resolved; skill was not activated",
      };
    },
    async refresh() {
      return catalog.refresh();
    },
    async refreshPath(filePath: string) {
      return catalog.refreshPath(filePath);
    },
    reconcile() {
      return catalog.reconcile();
    },
    close() {
      unsubscribe();
      catalog.close();
    },
  };
}
