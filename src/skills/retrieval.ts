import type { Bm25Index, RetrievalContext, RetrievalHit, SkillMetadata } from "./types.ts";

type FieldName = "name" | "aliases" | "tags" | "description";
type TermCounts = Partial<Record<FieldName, number>>;
type IndexedDocument = {
  skill: SkillMetadata;
  termCounts: Map<string, TermCounts>;
  excludedTerms: Set<string>;
  documentLength: number;
};
type ContextTokens = { stack: string[]; phase: string[] };
type TermScoreOptions = {
  term: string;
  counts: TermCounts;
  document: IndexedDocument;
  postings: Map<string, Set<string>>;
  documentCount: number;
  averageLength: number;
};
type DocumentScoreOptions = {
  document: IndexedDocument;
  queryTerms: string[];
  queryTokens: string[];
  directTerms: Set<string>;
  context: ContextTokens;
  postings: Map<string, Set<string>>;
  documentCount: number;
  averageLength: number;
};

const FIELD_WEIGHTS = {
  name: 4,
  aliases: 3,
  tags: 2,
  description: 1,
} satisfies Record<FieldName, number>;
const FIELD_NAMES = ["name", "aliases", "tags", "description"] as const satisfies readonly FieldName[];
const K1 = 1.2;
const LENGTH_NORMALIZATION = 0.75;
const EXACT_NAME_BOOST = 3;
const STACK_BOOST = 0.45;
const PHASE_BOOST = 0.3;
const MAX_RESULTS = 5;
const ALIAS_MATCH_WEIGHT = 0.5;

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "could", "find", "for", "from", "how", "i", "in", "into", "is", "it", "me", "my", "need", "of", "on", "or", "please", "skill", "skills", "tell", "the", "this", "to", "using", "what", "with", "you",
  "al", "como", "con", "de", "del", "desde", "el", "en", "es", "esta", "este", "la", "las", "lo", "los", "mi", "para", "por", "que", "se", "su", "un", "una", "y",
]);

const ALIASES = {
  a11y: ["accessibility", "wcag"],
  accesibilidad: ["accessibility", "a11y", "wcag"],
  accessibility: ["accesibilidad", "wcag"],
  alto: ["high"],
  cpu: ["performance", "bottleneck"],
  autenticacion: ["authentication", "auth"],
  authentication: ["autenticacion", "auth"],
  auth: ["authentication", "autenticacion"],
  contrasena: ["password"],
  delegar: ["delegate", "delegation", "orchestration", "orquesta"],
  delegacion: ["delegate", "delegation", "orchestration", "orquesta"],
  depuracion: ["debugging", "troubleshooting"],
  debugging: ["depuracion", "troubleshooting"],
  diseno: ["design"],
  design: ["diseno", "disena"],
  disena: ["design"],
  estetica: ["design", "style"],
  explicitos: ["explicit", "delegation"],
  funcion: ["function"],
  grants: ["grant", "delegation", "orchestration", "orquesta"],
  independientes: ["independent"],
  indices: ["index", "indexes", "indexing"],
  limites: ["limits", "limit", "bounded", "constraints"],
  rendimiento: ["performance"],
  performance: ["rendimiento"],
  perfila: ["profile", "profiling", "performance"],
  perfilar: ["profile", "profiling", "performance"],
  pruebas: ["testing", "tests"],
  prueba: ["testing", "test"],
  recuperacion: ["recovery", "reset"],
  riesgos: ["risk", "threat", "secrets", "sessions", "harden", "audit", "trusted"],
  seguridad: ["security"],
  security: ["seguridad"],
  sesion: ["session", "sessions"],
  sesiones: ["session", "sessions"],
  session: ["sesion", "sessions"],
  suiza: ["swiss"],
  tareas: ["tasks", "work"],
  test: ["testing", "tests"],
  uso: ["usage"],
  optimizarla: ["optimize", "optimization"],
} as const satisfies Record<string, readonly string[]>;

const PHASE_TERMS = {
  debug: ["debugging", "troubleshooting", "diagnose"],
  design: ["aesthetic", "aesthetics", "style", "visual", "layout", "typography", "grid", "branding"],
  implement: ["implementation", "build", "create", "configure"],
  implementation: ["implement", "build", "create", "configure"],
  plan: ["planning", "research", "design"],
  research: ["investigate", "planning", "plan"],
  review: ["audit", "inspect", "verify"],
  verify: ["verification", "review", "test"],
} as const satisfies Record<string, readonly string[]>;

export function normalizeTokens(text: string): string[] {
  const normalized = text.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("en-US");
  return (normalized.match(/[\p{L}\p{N}]+/gu) ?? []).filter((token) => !STOPWORDS.has(token));
}

export function expandQueryTokens(text: string): string[] {
  const tokens = normalizeTokens(text);
  const terms = new Set<string>();
  const testFirstIntent = tokens.some((token, index) => token === "test" && tokens[index + 1] === "first");
  for (const token of tokens) {
    terms.add(token);
    if (testFirstIntent && token === "test") continue;
    for (const alias of ALIASES[token as keyof typeof ALIASES] ?? []) {
      for (const expanded of normalizeTokens(alias)) terms.add(expanded);
    }
  }
  if (testFirstIntent) {
    for (const token of normalizeTokens("test-driven-development")) terms.add(token);
  }
  if (/\ba\s*\/\s*b\b/iu.test(text)) {
    for (const token of normalizeTokens("ab testing experiment")) terms.add(token);
  }
  return [...terms];
}

function exactPhraseInQuery(queryTokens: string[], name: string): boolean {
  const nameTokens = normalizeTokens(name);
  if (nameTokens.length === 0 || nameTokens.length > queryTokens.length) return false;
  if (nameTokens.length === 1) return queryTokens.length === 1 && queryTokens[0] === nameTokens[0];
  return queryTokens.some((_, start) => nameTokens.every((token, offset) => queryTokens[start + offset] === token));
}

function excludedDescriptionTerms(description: string): Set<string> {
  const terms = new Set<string>();
  for (const match of description.matchAll(/\bnot\s+for\b([^.;]+)/giu)) {
    for (const token of normalizeTokens(match[1] ?? "")) terms.add(token);
  }
  return terms;
}

function hasPositiveTerm(document: IndexedDocument, term: string): boolean {
  const counts = document.termCounts.get(term);
  return Boolean(counts && (counts.name || counts.aliases || counts.tags));
}

function indexSkill(skill: SkillMetadata): IndexedDocument {
  const fields = {
    name: normalizeTokens(skill.name),
    aliases: normalizeTokens(skill.aliases.join(" ")),
    tags: normalizeTokens(skill.tags.join(" ")),
    description: normalizeTokens(skill.description),
  } satisfies Record<FieldName, string[]>;
  const termCounts = new Map<string, TermCounts>();
  let documentLength = 0;
  for (const field of FIELD_NAMES) {
    const tokens = fields[field];
    documentLength += tokens.length * FIELD_WEIGHTS[field];
    for (const token of tokens) {
      const counts = termCounts.get(token) ?? {};
      counts[field] = (counts[field] ?? 0) + 1;
      termCounts.set(token, counts);
    }
  }
  return { skill, termCounts, excludedTerms: excludedDescriptionTerms(skill.description), documentLength };
}

function contextTokens(context: RetrievalContext): ContextTokens {
  const stack = [...new Set((context.stack ?? []).flatMap(normalizeTokens))];
  const phaseName = normalizeTokens(context.phase ?? "").join(" ");
  const phaseAliases = PHASE_TERMS[phaseName as keyof typeof PHASE_TERMS] ?? [];
  const phase = [...new Set([...normalizeTokens(phaseName), ...phaseAliases.flatMap(normalizeTokens)])];
  return { stack, phase };
}

function weightedFrequency(counts: TermCounts): number {
  return FIELD_NAMES.reduce((total, field) => total + (counts[field] ?? 0) * FIELD_WEIGHTS[field], 0);
}

function scoreTerm({ term, counts, document, postings, documentCount, averageLength }: TermScoreOptions): number {
  const frequency = weightedFrequency(counts);
  const documentFrequency = postings.get(term)?.size ?? 0;
  const inverseDocumentFrequency = Math.log(1 + (documentCount - documentFrequency + 0.5) / (documentFrequency + 0.5));
  const normalization = K1 * (1 - LENGTH_NORMALIZATION + LENGTH_NORMALIZATION * document.documentLength / averageLength);
  return inverseDocumentFrequency * (frequency * (K1 + 1)) / (frequency + normalization);
}

function scoreContext(document: IndexedDocument, context: ContextTokens): number {
  const stackScore = context.stack.filter((token) => document.termCounts.has(token) && (!document.excludedTerms.has(token) || hasPositiveTerm(document, token))).length * STACK_BOOST;
  const phaseScore = context.phase.filter((token) => document.termCounts.has(token) && (!document.excludedTerms.has(token) || hasPositiveTerm(document, token))).length * PHASE_BOOST;
  return stackScore + phaseScore;
}

function scoreDocument(options: DocumentScoreOptions): RetrievalHit | undefined {
  const { document, queryTerms, queryTokens, directTerms, context, postings, documentCount, averageLength } = options;
  const matchedTerms = queryTerms.filter((term) =>
    document.termCounts.has(term) && (!document.excludedTerms.has(term) || hasPositiveTerm(document, term)),
  );
  if (matchedTerms.length === 0) return undefined;
  const score = matchedTerms.reduce((total, term) => {
    const counts = document.termCounts.get(term);
    const weight = directTerms.has(term) ? 1 : ALIAS_MATCH_WEIGHT;
    return total + (counts ? scoreTerm({ term, counts, document, postings, documentCount, averageLength }) * weight : 0);
  }, 0);
  const exactName = exactPhraseInQuery(queryTokens, document.skill.name);
  const exactNameBoost = exactName ? EXACT_NAME_BOOST : 0;
  return {
    skill: document.skill,
    score: score + exactNameBoost + scoreContext(document, context),
    matchedTerms: [...new Set(matchedTerms)].sort((a, b) => a.localeCompare(b, "en")),
    exactName,
  };
}

function candidateIds(queryTerms: string[], postings: Map<string, Set<string>>): Set<string> {
  const ids = new Set<string>();
  for (const term of queryTerms) for (const id of postings.get(term) ?? []) ids.add(id);
  return ids;
}

function resultLimit(requestedLimit: number | undefined): number {
  if (requestedLimit === undefined || !Number.isFinite(requestedLimit)) return MAX_RESULTS;
  return Math.max(0, Math.min(MAX_RESULTS, Math.trunc(requestedLimit)));
}

function compareHits(left: RetrievalHit, right: RetrievalHit): number {
  return right.score - left.score || left.skill.name.localeCompare(right.skill.name, "en") || left.skill.id.localeCompare(right.skill.id, "en");
}

export function createBm25Index(initialSkills: SkillMetadata[] = []): Bm25Index {
  const documents = new Map<string, IndexedDocument>();
  const postings = new Map<string, Set<string>>();
  let totalDocumentLength = 0;

  const remove = (id: string): void => {
    const document = documents.get(id);
    if (!document) return;
    documents.delete(id);
    totalDocumentLength -= document.documentLength;
    for (const term of document.termCounts.keys()) {
      const ids = postings.get(term);
      ids?.delete(id);
      if (ids?.size === 0) postings.delete(term);
    }
  };

  const upsert = (skill: SkillMetadata): void => {
    remove(skill.id);
    const document = indexSkill(skill);
    documents.set(skill.id, document);
    totalDocumentLength += document.documentLength;
    for (const term of document.termCounts.keys()) {
      const ids = postings.get(term) ?? new Set<string>();
      ids.add(skill.id);
      postings.set(term, ids);
    }
  };

  const search = (query: string, context: RetrievalContext = {}): RetrievalHit[] => {
    const queryTokens = normalizeTokens(query);
    const queryTerms = expandQueryTokens(query);
    const directTerms = new Set(queryTokens);
    if (queryTokens.some((token, index) => token === "test" && queryTokens[index + 1] === "first")) {
      for (const term of normalizeTokens("test-driven-development")) directTerms.add(term);
    }
    if (/\ba\s*\/\s*b\b/iu.test(query)) directTerms.add("ab");
    if (queryTerms.length === 0 || documents.size === 0) return [];
    const candidates = candidateIds(queryTerms, postings);
    if (candidates.size === 0) return [];

    const contextual = contextTokens(context);
    const averageLength = totalDocumentLength / Math.max(documents.size, 1) || 1;
    const scored = [...candidates].flatMap((id) => {
      const document = documents.get(id);
      if (!document) return [];
      const result = scoreDocument({
        document,
        queryTerms,
        queryTokens,
        directTerms,
        context: contextual,
        postings,
        documentCount: documents.size,
        averageLength,
      });
      return result ? [result] : [];
    });
    return scored.sort(compareHits).slice(0, resultLimit(context.limit));
  };

  for (const skill of initialSkills) upsert(skill);
  return {
    get size() {
      return documents.size;
    },
    upsert,
    remove,
    search,
  };
}
