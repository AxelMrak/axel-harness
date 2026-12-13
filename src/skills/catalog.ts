import { watch as fsWatch, type Dirent, type FSWatcher, type Stats } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, relative, resolve, sep } from "node:path";
import { open, readdir, realpath, stat, type FileHandle } from "node:fs/promises";
import { parseDocument } from "yaml";
import type {
  CatalogChangeSet,
  CatalogDiagnostic,
  CatalogListener,
  CatalogOptions,
  CatalogSnapshot,
  CatalogDriftReport,
  NativeInvocation,
  SkillCatalog,
  SkillMetadata,
  SkillNameCollision,
  SkillScope,
  SkillSource,
} from "./types.ts";

type ResolvedScope = {
  id: string;
  root: string;
  realRoot: string;
  source: SkillSource;
};

type Frontmatter = {
  name: string;
  description: string;
  aliases: string[];
  tags: string[];
  disableModelInvocation: boolean;
};

type FrontmatterResult =
  | { kind: "skill"; value: Frontmatter }
  | { kind: "skip" }
  | { kind: "invalid"; message: string };

type Exclusion = { lexical: string; canonical: string };

const DEFAULT_DENIED_ROOTS = [
  resolve(homedir(), ".agents", "quarantine"),
  resolve(homedir(), ".pi", "agent", "backups"),
];
const IGNORED_DIRECTORIES = new Set([".git", "node_modules", ".pi", "backups", "quarantine"]);
const DEFAULT_FRONTMATTER_BYTE_LIMIT = 64 * 1024;
const READ_CHUNK_SIZE = 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWithin(root: string, candidate: string): boolean {
  const pathFromRoot = relative(root, candidate);
  return pathFromRoot === "" || (pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !pathFromRoot.startsWith(sep));
}

function normalizeList(value: unknown): string[] {
  let values: unknown[];
  if (Array.isArray(value)) values = value;
  else if (typeof value === "string") values = [value];
  else values = [];
  return [...new Set(values.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean))];
}

function normalizeNameFromPath(filePath: string): string {
  const parent = basename(dirname(filePath));
  return basename(filePath).toLowerCase() === "skill.md" ? parent : basename(filePath, extname(filePath));
}

function skillId(scopeId: string, filePath: string, scopeRoot: string): string {
  const relativePath = relative(scopeRoot, filePath).split(sep).join("/");
  return `${scopeId}:${relativePath}`;
}

async function canonicalOrResolved(path: string): Promise<string> {
  const absolute = resolve(path);
  try {
    return await realpath(absolute);
  } catch {
    return absolute;
  }
}

async function readFrontmatter(filePath: string, byteLimit: number): Promise<FrontmatterResult> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(filePath, "r");
    let source = "";
    let bytesReadTotal = 0;

    while (bytesReadTotal < byteLimit) {
      const buffer = Buffer.alloc(Math.min(READ_CHUNK_SIZE, byteLimit - bytesReadTotal));
      const result = await handle.read(buffer, 0, buffer.length, null);
      if (result.bytesRead === 0) break;
      bytesReadTotal += result.bytesRead;
      source += buffer.toString("utf8", 0, result.bytesRead);

      const opening = /^(?:\uFEFF)?---[ \t]*\r?\n/.exec(source);
      if (!opening) {
        if (source.length >= 4 || bytesReadTotal >= byteLimit) {
          return basename(filePath).toLowerCase() === "skill.md"
            ? { kind: "invalid", message: "SKILL.md must begin with YAML frontmatter" }
            : { kind: "skip" };
        }
        continue;
      }

      const frontmatterStart = opening[0].length;
      const closing = /\r?\n---[ \t]*(?:\r?\n|$)/.exec(source.slice(frontmatterStart));
      if (!closing) continue;

      const yamlText = source.slice(frontmatterStart, frontmatterStart + closing.index);
      const document = parseDocument(yamlText, { uniqueKeys: true });
      if (document.errors.length > 0) {
        return { kind: "invalid", message: document.errors[0]?.message ?? "Invalid YAML frontmatter" };
      }

      let value: unknown;
      try {
        value = document.toJS();
      } catch (error) {
        return { kind: "invalid", message: error instanceof Error ? error.message : "Invalid YAML frontmatter" };
      }
      if (!isRecord(value)) return { kind: "invalid", message: "Frontmatter must be a YAML mapping" };

      const name = typeof value.name === "string" ? value.name.trim() : "";
      const description = typeof value.description === "string" ? value.description.trim() : "";
      if (!name || !description) {
        return { kind: "invalid", message: "Frontmatter requires non-empty name and description fields" };
      }
      const metadata = isRecord(value.metadata) ? value.metadata : {};
      return {
        kind: "skill",
        value: {
          name,
          description,
          aliases: normalizeList(value.aliases).concat(normalizeList(metadata.aliases)),
          tags: normalizeList(value.tags).concat(normalizeList(metadata.tags)),
          // Match Pi's 1.8.0 semantics: only the YAML boolean true disables model invocation.
          disableModelInvocation: value["disable-model-invocation"] === true,
        },
      };
    }

    return { kind: "invalid", message: `Frontmatter is unterminated or exceeds ${byteLimit} bytes` };
  } catch (error) {
    return { kind: "invalid", message: error instanceof Error ? error.message : "Unable to read frontmatter" };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function makeDiagnostic(
  code: CatalogDiagnostic["code"],
  message: string,
  filePath?: string,
  scopeId?: string,
): CatalogDiagnostic {
  return { code, message, ...(filePath ? { path: filePath } : {}), ...(scopeId ? { scopeId } : {}) };
}

function listNameCollisions(skills: SkillMetadata[]): SkillNameCollision[] {
  const names = new Map<string, string[]>();
  for (const skill of skills) {
    const key = skill.name.toLocaleLowerCase("en-US");
    const ids = names.get(key) ?? [];
    ids.push(skill.id);
    names.set(key, ids);
  }
  return [...names.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([name, skillIds]) => ({ name, skillIds: skillIds.sort() }))
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
}

function equalSkill(left: SkillMetadata, right: SkillMetadata): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export async function createSkillCatalog(options: CatalogOptions): Promise<SkillCatalog> {
  const diagnostics: CatalogDiagnostic[] = [];
  const defaultScope: SkillScope & { kind: "project" } = {
    id: "canonical-library",
    root: options.libraryRoot,
    kind: "project",
    trusted: true,
  };
  const sourceScopes: Array<SkillScope | (SkillScope & { kind: "project" })> = [defaultScope, ...(options.scopes ?? [])];
  const resolvedScopes: ResolvedScope[] = [];
  const seenScopeIds = new Set<string>();
  const deniedRoots = await Promise.all([...DEFAULT_DENIED_ROOTS, ...(options.deniedRoots ?? [])].map(canonicalOrResolved));
  const exclusions: Exclusion[] = [];
  for (const item of options.policyExcludedPaths ?? []) {
    exclusions.push({ lexical: resolve(item), canonical: await canonicalOrResolved(item) });
  }
  const blockedSkillNames = new Set(options.policyExcludedNames ?? []);
  const excludedSkillNames = new Set((options.policyExcludedNames ?? []).map((name) => name.toLocaleLowerCase("en-US")));
  for (const item of options.policyExcludedPaths ?? []) blockedSkillNames.add(normalizeNameFromPath(item));
  const nativePaths = new Set(await Promise.all((options.nativeSkillPaths ?? []).map(canonicalOrResolved)));
  const byteLimit = options.frontmatterByteLimit ?? DEFAULT_FRONTMATTER_BYTE_LIMIT;

  for (const source of sourceScopes) {
    if (seenScopeIds.has(source.id)) {
      diagnostics.push(makeDiagnostic("read-error", `Duplicate scope id: ${source.id}`, source.root, source.id));
      continue;
    }
    seenScopeIds.add(source.id);
    if (!source.trusted) {
      diagnostics.push(makeDiagnostic("untrusted-scope", "Untrusted scope was not scanned", source.root, source.id));
      continue;
    }
    const root = resolve(source.root);
    let realRoot: string;
    try {
      realRoot = await realpath(root);
      const rootStats = await stat(realRoot);
      if (!rootStats.isDirectory()) throw new Error("Scope root is not a directory");
    } catch (error) {
      diagnostics.push(makeDiagnostic("read-error", error instanceof Error ? error.message : "Scope root unavailable", root, source.id));
      continue;
    }
    if (deniedRoots.some((denied) => isWithin(denied, root) || isWithin(denied, realRoot))) {
      diagnostics.push(makeDiagnostic("denied-root", "Scope root is within a denied directory", root, source.id));
      continue;
    }
    resolvedScopes.push({
      id: source.id,
      root,
      realRoot,
      source: source.id === "canonical-library" ? "canonical-library" : source.kind,
    });
  }

  const entries = new Map<string, SkillMetadata>();
  const previousEntries = new Map<string, SkillMetadata>();
  const listeners = new Set<CatalogListener>();
  const watchers: FSWatcher[] = [];
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let fullRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;
  let closed = false;
  let currentDiagnostics = diagnostics;

  const snapshot = (): CatalogSnapshot => {
    const skills = [...entries.values()].sort((a, b) => a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id, "en"));
    return {
      revision,
      skills,
      blockedSkillNames: [...blockedSkillNames].sort((a, b) => a.localeCompare(b, "en")),
      nameCollisions: listNameCollisions(skills),
      diagnostics: [...currentDiagnostics],
    };
  };

  const emit = (changeSet: CatalogChangeSet): void => {
    if (changeSet.upserted.length === 0 && changeSet.removedIds.length === 0) return;
    for (const listener of listeners) listener(changeSet);
  };

  const excluded = (filePath: string, canonicalPath: string): boolean =>
    exclusions.some((item) => isWithin(item.lexical, filePath) || isWithin(item.canonical, canonicalPath));

  const addFile = async (
    scope: ResolvedScope,
    filePath: string,
    output: Map<string, SkillMetadata>,
    scannedCanonicalPaths: Set<string>,
    localDiagnostics: CatalogDiagnostic[],
  ): Promise<void> => {
    const absoluteFile = resolve(filePath);
    let canonicalPath: string;
    try {
      canonicalPath = await realpath(absoluteFile);
    } catch (error) {
      localDiagnostics.push(makeDiagnostic("read-error", error instanceof Error ? error.message : "Skill path unavailable", absoluteFile, scope.id));
      return;
    }
    if (!isWithin(scope.realRoot, canonicalPath)) {
      localDiagnostics.push(makeDiagnostic("outside-scope", "Symlink or file resolves outside its authorized root", absoluteFile, scope.id));
      return;
    }
    if (deniedRoots.some((denied) => isWithin(denied, canonicalPath))) {
      localDiagnostics.push(makeDiagnostic("denied-root", "Skill path is within a denied directory", absoluteFile, scope.id));
      return;
    }
    if (excluded(absoluteFile, canonicalPath)) {
      blockedSkillNames.add(normalizeNameFromPath(absoluteFile));
      return;
    }
    if (scannedCanonicalPaths.has(canonicalPath)) return;
    scannedCanonicalPaths.add(canonicalPath);

    const parsed = await readFrontmatter(absoluteFile, byteLimit);
    if (parsed.kind === "skip") return;
    if (parsed.kind === "invalid") {
      if (basename(absoluteFile).toLowerCase() === "skill.md" || parsed.message !== "SKILL.md must begin with YAML frontmatter") {
        localDiagnostics.push(makeDiagnostic("invalid-frontmatter", parsed.message, absoluteFile, scope.id));
      }
      return;
    }

    const frontmatter = parsed.value;
    const isNative = nativePaths.has(canonicalPath);
    let nativeInvocation: NativeInvocation;
    if (frontmatter.disableModelInvocation) nativeInvocation = "manual-only";
    else if (isNative) nativeInvocation = "enabled";
    else nativeInvocation = "not-discovered";
    const metadata: SkillMetadata = {
      id: skillId(scope.id, absoluteFile, scope.root),
      name: frontmatter.name,
      description: frontmatter.description,
      aliases: [...new Set(frontmatter.aliases)],
      tags: [...new Set(frontmatter.tags)],
      filePath: absoluteFile,
      canonicalPath,
      scopeId: scope.id,
      source: scope.source,
      disableModelInvocation: frontmatter.disableModelInvocation,
      nativeInvocation,
      invocationRestriction: nativeInvocation === "enabled" ? "none" : "manual-only",
    };
    if (excludedSkillNames.has(metadata.name.toLocaleLowerCase("en-US"))) {
      blockedSkillNames.add(metadata.name);
      return;
    }
    output.set(metadata.id, metadata);
  };

  const scanScope = async (
    scope: ResolvedScope,
    output: Map<string, SkillMetadata>,
    scannedCanonicalPaths: Set<string>,
    localDiagnostics: CatalogDiagnostic[],
  ): Promise<void> => {
    const visitedDirectories = new Set<string>();
    const visit = async (directory: string): Promise<void> => {
      let canonicalDirectory: string;
      try {
        canonicalDirectory = await realpath(directory);
      } catch (error) {
        localDiagnostics.push(makeDiagnostic("read-error", error instanceof Error ? error.message : "Directory unavailable", directory, scope.id));
        return;
      }
      if (!isWithin(scope.realRoot, canonicalDirectory)) {
        localDiagnostics.push(makeDiagnostic("outside-scope", "Directory resolves outside its authorized root", directory, scope.id));
        return;
      }
      if (visitedDirectories.has(canonicalDirectory)) return;
      visitedDirectories.add(canonicalDirectory);

      let children: Dirent[];
      try {
        children = await readdir(directory, { withFileTypes: true });
      } catch (error) {
        localDiagnostics.push(makeDiagnostic("read-error", error instanceof Error ? error.message : "Unable to list directory", directory, scope.id));
        return;
      }

      const skillFile = children.find((entry) => entry.name.toLowerCase() === "skill.md");
      if (skillFile) {
        await addFile(scope, resolve(directory, skillFile.name), output, scannedCanonicalPaths, localDiagnostics);
        return;
      }

      for (const entry of children.sort((a, b) => a.name.localeCompare(b.name, "en"))) {
        if (entry.isDirectory()) {
          if (IGNORED_DIRECTORIES.has(entry.name) || entry.name.startsWith(".")) continue;
          await visit(resolve(directory, entry.name));
          continue;
        }
        if (entry.isFile() && extname(entry.name).toLowerCase() === ".md") {
          await addFile(scope, resolve(directory, entry.name), output, scannedCanonicalPaths, localDiagnostics);
          continue;
        }
        if (!entry.isSymbolicLink()) continue;

        const linkPath = resolve(directory, entry.name);
        let target: string;
        try {
          target = await realpath(linkPath);
        } catch {
          continue;
        }
        if (!isWithin(scope.realRoot, target)) {
          localDiagnostics.push(makeDiagnostic("outside-scope", "Symlink resolves outside its authorized root", linkPath, scope.id));
          continue;
        }
        let targetStats: Stats;
        try {
          targetStats = await stat(target);
        } catch {
          continue;
        }
        if (targetStats.isDirectory()) {
          if (!IGNORED_DIRECTORIES.has(entry.name) && !entry.name.startsWith(".")) await visit(linkPath);
        } else if (targetStats.isFile() && extname(entry.name).toLowerCase() === ".md") {
          await addFile(scope, linkPath, output, scannedCanonicalPaths, localDiagnostics);
        }
      }
    };
    await visit(scope.root);
  };

  const refreshPath = async (filePath: string): Promise<CatalogChangeSet> => {
    const absoluteFile = resolve(filePath);
    const scope = resolvedScopes.find((candidate) => isWithin(candidate.root, absoluteFile));
    if (!scope || extname(absoluteFile).toLowerCase() !== ".md") {
      return refresh();
    }

    const id = skillId(scope.id, absoluteFile, scope.root);
    const next = new Map(entries);
    const localDiagnostics = currentDiagnostics.filter((diagnostic) => diagnostic.path !== absoluteFile);
    let processedFiles = 0;
    try {
      const fileStats = await stat(absoluteFile);
      if (fileStats.isFile()) {
        processedFiles = 1;
        const seenCanonical = new Set([...next.values()].filter((skill) => skill.id !== id).map((skill) => skill.canonicalPath));
        await addFile(scope, absoluteFile, next, seenCanonical, localDiagnostics);
      } else {
        next.delete(id);
      }
    } catch {
      next.delete(id);
    }

    const upserted: SkillMetadata[] = [];
    const removedIds: string[] = [];
    const before = entries.get(id);
    const after = next.get(id);
    if (before && !after) removedIds.push(id);
    if (after && (!before || !equalSkill(before, after))) upserted.push(after);
    if (upserted.length > 0 || removedIds.length > 0) revision += 1;
    previousEntries.clear();
    for (const [entryId, skill] of entries) previousEntries.set(entryId, skill);
    entries.clear();
    for (const [entryId, skill] of next) entries.set(entryId, skill);
    currentDiagnostics = localDiagnostics;
    const changeSet = { revision, processedFiles, upserted, removedIds, diagnostics: [...localDiagnostics] };
    emit(changeSet);
    return changeSet;
  };

  const refresh = async (): Promise<CatalogChangeSet> => {
    const next = new Map<string, SkillMetadata>();
    const scannedCanonicalPaths = new Set<string>();
    const localDiagnostics = diagnostics.slice();
    let processedFiles = 0;
    for (const scope of resolvedScopes) {
      const before = next.size;
      await scanScope(scope, next, scannedCanonicalPaths, localDiagnostics);
      processedFiles += next.size - before;
    }

    const upserted: SkillMetadata[] = [];
    const removedIds: string[] = [];
    for (const [id, skill] of next) {
      const previous = entries.get(id);
      if (!previous || !equalSkill(previous, skill)) upserted.push(skill);
    }
    for (const id of entries.keys()) if (!next.has(id)) removedIds.push(id);
    if (revision === 0 || upserted.length > 0 || removedIds.length > 0) revision += 1;
    previousEntries.clear();
    for (const [entryId, skill] of entries) previousEntries.set(entryId, skill);
    entries.clear();
    for (const [id, skill] of next) entries.set(id, skill);
    currentDiagnostics = localDiagnostics;
    const changeSet = { revision, processedFiles, upserted, removedIds, diagnostics: [...localDiagnostics] };
    emit(changeSet);
    return changeSet;
  };

  const reconcile = (): CatalogDriftReport => {
    const current = snapshot();
    const currentIds = new Set(current.skills.map((skill) => skill.id));
    const previousIds = new Set([...previousEntries.values()].map((skill) => skill.id));
    // newSkills: in current snapshot but not previously tracked
    const newSkills = current.skills.filter((skill) => !previousIds.has(skill.id));
    // removedSkills: previously tracked but no longer in current snapshot
    const previousSkills = [...previousEntries.values()];
    const removedSkills = previousSkills.filter((skill) => !currentIds.has(skill.id));
    // changedSkills: same id, different metadata
    const changedSkills: Array<{ before: SkillMetadata; after: SkillMetadata }> = [];
    for (const skill of current.skills) {
      const before = previousEntries.get(skill.id);
      if (before && !equalSkill(before, skill)) changedSkills.push({ before, after: skill });
    }
    // unauthorizedSkills: newly discovered skills not yet authorized
    const unauthorizedSkills = newSkills.filter((skill) => skill.nativeInvocation !== "manual-only");
    // staleSkills: skills whose metadata changed since last tracked version
    const staleSkills = changedSkills.map((change) => change.after);

    // Establish current state as baseline for the next reconciliation.
    previousEntries.clear();
    for (const [entryId, skill] of entries) previousEntries.set(entryId, skill);

    return { newSkills, removedSkills, changedSkills, unauthorizedSkills, staleSkills };
  };

  const scheduleFullRefresh = (): void => {
    if (fullRefreshTimer) clearTimeout(fullRefreshTimer);
    fullRefreshTimer = setTimeout(() => {
      fullRefreshTimer = undefined;
      void refresh().catch((error) => {
        currentDiagnostics = [...currentDiagnostics, makeDiagnostic("watch-error", error instanceof Error ? error.message : "Refresh failed")];
      });
    }, 30);
  };

  const schedulePathRefresh = (filePath: string): void => {
    const previous = timers.get(filePath);
    if (previous) clearTimeout(previous);
    const timer = setTimeout(() => {
      timers.delete(filePath);
      void refreshPath(filePath).catch((error) => {
        currentDiagnostics = [...currentDiagnostics, makeDiagnostic("watch-error", error instanceof Error ? error.message : "Path refresh failed", filePath)];
      });
    }, 30);
    timers.set(filePath, timer);
  };

  const catalog: SkillCatalog = {
    snapshot,
    refresh,
    refreshPath,
    reconcile,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch() {
      if (closed || watchers.length > 0) return;
      for (const scope of resolvedScopes) {
        try {
          const watcher = fsWatch(scope.root, { recursive: true }, (_eventType, filename) => {
            if (!filename) {
              scheduleFullRefresh();
              return;
            }
            const changedPath = resolve(scope.root, filename.toString());
            if (extname(changedPath).toLowerCase() === ".md") schedulePathRefresh(changedPath);
            else scheduleFullRefresh();
          });
          watcher.on("error", (error) => {
            currentDiagnostics = [...currentDiagnostics, makeDiagnostic("watch-error", error.message, scope.root, scope.id)];
          });
          watchers.push(watcher);
        } catch (error) {
          currentDiagnostics = [...currentDiagnostics, makeDiagnostic("watch-error", error instanceof Error ? error.message : "Unable to watch scope", scope.root, scope.id)];
        }
      }
      if (watchers.length > 0) scheduleFullRefresh();
    },
    close() {
      if (closed) return;
      closed = true;
      for (const watcher of watchers) watcher.close();
      watchers.length = 0;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      if (fullRefreshTimer) clearTimeout(fullRefreshTimer);
      fullRefreshTimer = undefined;
      listeners.clear();
    },
  };

  await refresh();
  if (options.watch) catalog.watch();
  return catalog;
}
