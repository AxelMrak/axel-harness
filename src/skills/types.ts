export type SkillSource = "canonical-library" | "project" | "package";
export type NativeInvocation = "enabled" | "manual-only" | "not-discovered";
export type InvocationRestriction = "none" | "manual-only";

export interface SkillScope {
  id: string;
  root: string;
  kind: "project" | "package";
  trusted: boolean;
}

export interface SkillMetadata {
  id: string;
  name: string;
  description: string;
  aliases: string[];
  tags: string[];
  filePath: string;
  canonicalPath: string;
  scopeId: string;
  source: SkillSource;
  disableModelInvocation: boolean;
  nativeInvocation: NativeInvocation;
  invocationRestriction: InvocationRestriction;
}

export interface RetrievalContext {
  stack?: string[];
  phase?: string;
  limit?: number;
}

export interface RetrievalHit {
  skill: SkillMetadata;
  score: number;
  matchedTerms: string[];
  exactName: boolean;
}

export interface Bm25Index {
  readonly size: number;
  upsert(skill: SkillMetadata): void;
  remove(id: string): void;
  search(query: string, context?: RetrievalContext): RetrievalHit[];
}

export interface SkillNameCollision {
  name: string;
  skillIds: string[];
}

export type CatalogDiagnosticCode =
  | "invalid-frontmatter"
  | "untrusted-scope"
  | "denied-root"
  | "outside-scope"
  | "read-error"
  | "watch-error";

export interface CatalogDiagnostic {
  code: CatalogDiagnosticCode;
  path?: string;
  scopeId?: string;
  message: string;
}

export interface CatalogSnapshot {
  revision: number;
  skills: SkillMetadata[];
  blockedSkillNames: string[];
  nameCollisions: SkillNameCollision[];
  diagnostics: CatalogDiagnostic[];
}

export interface CatalogChangeSet {
  revision: number;
  processedFiles: number;
  upserted: SkillMetadata[];
  removedIds: string[];
  diagnostics: CatalogDiagnostic[];
}

export interface CatalogOptions {
  libraryRoot: string;
  scopes?: SkillScope[];
  policyExcludedPaths?: string[];
  policyExcludedNames?: string[];
  nativeSkillPaths?: string[];
  deniedRoots?: string[];
  watch?: boolean;
  frontmatterByteLimit?: number;
}

export type CatalogListener = (changes: CatalogChangeSet) => void;

export type CatalogDriftReport = {
  newSkills: SkillMetadata[];
  removedSkills: SkillMetadata[];
  changedSkills: Array<{ before: SkillMetadata; after: SkillMetadata }>;
  unauthorizedSkills: SkillMetadata[];
  staleSkills: SkillMetadata[];
};

export interface SkillCatalog {
  snapshot(): CatalogSnapshot;
  refresh(): Promise<CatalogChangeSet>;
  refreshPath(filePath: string): Promise<CatalogChangeSet>;
  reconcile(): CatalogDriftReport;
  subscribe(listener: CatalogListener): () => void;
  watch(): void;
  close(): void;
}

export type RecommendationDecision = "recommend" | "abstain" | "ambiguous" | "policy-blocked";
export type ResolutionStatus = "resolved" | "manual-only" | "policy-blocked" | "not-found" | "ambiguous";

export interface SkillRecommendation extends RetrievalHit {
  invocationRestriction: InvocationRestriction;
  activationStatus: "not-activated";
  duplicateName: boolean;
}

export interface SkillRecommendationResult {
  decision: RecommendationDecision;
  candidates: SkillRecommendation[];
  selected?: SkillRecommendation;
  activationStatus: "not-activated";
  reason: string;
  blockedSkillNames?: string[];
}

export interface SkillResolution {
  status: ResolutionStatus;
  skill?: SkillMetadata;
  canonicalPath?: string;
  invocationRestriction?: InvocationRestriction;
  activationStatus: "not-activated";
  reason: string;
}

export interface SkillRouter {
  discover(): SkillMetadata[];
  discoverDiagnostics(): CatalogDiagnostic[];
  recommend(query: string, context?: RetrievalContext): SkillRecommendationResult;
  resolve(skillId: string): SkillResolution;
  reconcile(): CatalogDriftReport;
  refresh(): Promise<CatalogChangeSet>;
  refreshPath(filePath: string): Promise<CatalogChangeSet>;
  close(): void;
}
