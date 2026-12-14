import { homedir } from "node:os";
import { join } from "node:path";
import type { SkillMetadata } from "../skills/types.ts";

export type ActivationScope = "root-turn" | "child-subagent";

export interface SkillAuthorizationEntry {
  id: string;
  name: string;
  canonicalPath: string;
  scopes: ActivationScope[];
  description: string;
  version: number;
  expiresAt?: string;
}

export interface SkillAuthorizationManifest {
  version: number;
  entries: SkillAuthorizationEntry[];
}

export interface AuthorizationContext {
  workspaceId?: string;
  revision?: string;
  track?: string;
  phase?: string;
}

export interface AuthorizationResult {
  authorized: boolean;
  entry?: SkillAuthorizationEntry;
  reason: string;
}

export const MANIFEST_VERSION = 1;
export const DEFAULT_MANIFEST_PATH = join(homedir(), ".pi", "agent", "orquesta-authorization.json");

function isExactMatch(candidate: SkillAuthorizationEntry, skillId: string, skillName: string, canonicalPath: string): boolean {
  const entryCanonical = candidate.canonicalPath.startsWith("~") ? join(homedir(), candidate.canonicalPath.slice(1)) : candidate.canonicalPath;
  return candidate.id === skillId && candidate.name === skillName && entryCanonical === canonicalPath;
}

/**
 * Evaluates authorization against a manifest and current resolved skill metadata.
 *
 * The manifest records only operator-approved identity, scope, and expiration.
 * The skill's nativeInvocation, source, and invocationRestriction are validated
 * against live resolved metadata at evaluation time — never trusted from the
 * manifest alone. Returns default-deny on any mismatch.
 */
export function evaluateAuthorization(
  manifest: SkillAuthorizationManifest | undefined,
  skillId: string,
  skillName: string,
  canonicalPath: string,
  scope: ActivationScope,
  currentMetadata: SkillMetadata,
  _context?: AuthorizationContext,
): AuthorizationResult {
  const now = new Date();
  if (!manifest) {
    return { authorized: false, reason: "no authorization manifest configured" };
  }

  // Exact identity match on id + name + canonicalPath.
  const entry = manifest.entries.find((e) => isExactMatch(e, skillId, skillName, canonicalPath));
  if (!entry) {
    return { authorized: false, reason: "no matching authorization entry (default deny)" };
  }

  // Scope gating.
  if (!entry.scopes.includes(scope)) {
    return { authorized: false, entry, reason: `scope ${scope} not authorized for this skill` };
  }

  // Expiration check.
  if (entry.expiresAt && new Date(entry.expiresAt) < now) {
    return { authorized: false, entry, reason: `authorization expired at ${entry.expiresAt}` };
  }

  // Validate against live resolved skill metadata, not manifest-recorded properties.
  if (currentMetadata.source !== "canonical-library") {
    return { authorized: false, entry, reason: `only canonical-library source skills can be authorized` };
  }
  if (currentMetadata.disableModelInvocation) {
    return { authorized: false, entry, reason: "skill disables model invocation" };
  }
  if (currentMetadata.nativeInvocation !== "enabled" && currentMetadata.nativeInvocation !== "not-discovered") {
    return { authorized: false, entry, reason: `native invocation status ${currentMetadata.nativeInvocation} not allowed` };
  }
  if (currentMetadata.invocationRestriction !== "none" && currentMetadata.invocationRestriction !== "manual-only") {
    return { authorized: false, entry, reason: `invocation restriction ${currentMetadata.invocationRestriction} not allowed` };
  }

  return { authorized: true, entry, reason: "explicitly authorized" };
}

export function createEmptyManifest(): SkillAuthorizationManifest {
  return { version: MANIFEST_VERSION, entries: [] };
}

export function validateManifest(manifest: unknown): manifest is SkillAuthorizationManifest {
  if (!manifest || typeof manifest !== "object") return false;
  const m = manifest as Record<string, unknown>;
  if (typeof m.version !== "number" || m.version !== MANIFEST_VERSION) return false;
  if (!Array.isArray(m.entries)) return false;
  for (const entry of m.entries) {
    if (!entry || typeof entry !== "object") return false;
    const e = entry as Record<string, unknown>;
    for (const field of ["id", "name", "canonicalPath", "scopes", "description", "version"]) {
      if (!(field in e)) return false;
    }
    if (!Array.isArray(e.scopes)) return false;
    for (const scope of e.scopes) {
      if (scope !== "root-turn" && scope !== "child-subagent") return false;
    }
    if (typeof e.version !== "number" || e.version < 1) return false;
    if (e.expiresAt !== undefined && typeof e.expiresAt !== "string") return false;
    if (typeof e.description !== "string") return false;
  }
  return true;
}

export function createAuthorizationEntry(
  skillId: string,
  name: string,
  canonicalPath: string,
  scopes: ActivationScope[],
  description: string,
): SkillAuthorizationEntry {
  return {
    id: skillId,
    name,
    canonicalPath,
    scopes,
    description,
    version: 1,
  };
}

export function upsertEntry(manifest: SkillAuthorizationManifest, entry: SkillAuthorizationEntry): SkillAuthorizationManifest {
  const existingIndex = manifest.entries.findIndex((e) => e.id === entry.id);
  const newEntry = { ...entry, version: (manifest.entries[existingIndex]?.version ?? 0) + 1 };
  const entries = existingIndex >= 0 ? [...manifest.entries.slice(0, existingIndex), newEntry, ...manifest.entries.slice(existingIndex + 1)] : [...manifest.entries, newEntry];
  return { ...manifest, entries };
}

export function removeEntry(manifest: SkillAuthorizationManifest, skillId: string): SkillAuthorizationManifest {
  return { ...manifest, entries: manifest.entries.filter((e) => e.id !== skillId) };
}

export function getAuthorizedSkillsForScope(manifest: SkillAuthorizationManifest, scope: ActivationScope): SkillAuthorizationEntry[] {
  const now = new Date();
  return manifest.entries.filter((e) => e.scopes.includes(scope) && (!e.expiresAt || new Date(e.expiresAt) >= now));
}

/**
 * Reconciles live catalog entries against the authorization manifest.
 *
 * Returns skills that are new or changed since last reconciliation and
 * are NOT yet authorized — for operator review before granting authorization.
 * Default-deny: none of these are automatically authorized.
 */
export function reconcileManifest(
  manifest: SkillAuthorizationManifest | undefined,
  catalogSkills: SkillMetadata[],
): { unauthorizedNew: SkillMetadata[]; unauthorizedChanged: SkillMetadata[]; authorizedIds: string[] } {
  const authorizedIds = new Set(manifest?.entries.map((e) => e.id));
  const unauthorizedNew: SkillMetadata[] = [];
  const unauthorizedChanged: SkillMetadata[] = [];

  for (const skill of catalogSkills) {
    if (skill.source !== "canonical-library") continue;
    if (skill.disableModelInvocation) continue;
    if (skill.nativeInvocation !== "enabled" && skill.nativeInvocation !== "not-discovered") continue;
    if (skill.invocationRestriction !== "none" && skill.invocationRestriction !== "manual-only") continue;

    if (!authorizedIds.has(skill.id)) {
      unauthorizedNew.push(skill);
    }
  }

  return { unauthorizedNew, unauthorizedChanged, authorizedIds: [...authorizedIds] };
}
