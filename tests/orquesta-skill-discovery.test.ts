import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createOrquestaAdapter, type OrquestaToolContext } from "../src/orquesta/pi-adapter.ts";
import type { SkillAuthorizationManifest } from "../src/orquesta/authorization.ts";
import { createSkillRouter } from "../src/skills/router.ts";
import type { SkillRouter } from "../src/skills/types.ts";

function writeSkill(root: string, name: string, description: string, disableModelInvocation = false): string {
  const directory = join(root, name);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, "SKILL.md");
  writeFileSync(path, `---\nname: ${name}\ndescription: ${description}\n${disableModelInvocation ? "disable-model-invocation: true\n" : ""}---\nPrivate synthetic skill body for ${name}.\n`);
  return path;
}

const currentRevision = { code: "code-a", environment: "env-a" };

function context(sessionKey: string, executeTodo: OrquestaToolContext["executeTodo"], workspaceId = "ws-test"): OrquestaToolContext {
  return {
    sessionKey,
    workspaceId,
    currentRevision,
    nativeReaderAvailable: true,
    authorization: { source: "user-message", eventId: "user-event-discovery" },
    executeTodo,
  };
}

function todo(taskId = 7) {
  let task: { id: number; status: "in_progress"; metadata: Record<string, unknown> } = {
    id: taskId,
    status: "in_progress",
    metadata: {},
  };
  return async (command: unknown) => {
    const input = command as { action: string; id?: number; metadata?: Record<string, unknown> };
    if (input.action === "get") return { isError: false, result: { details: { tasks: [structuredClone(task)] } } };
    if (input.action === "update" && input.metadata) {
      task = { ...task, metadata: { ...task.metadata, ...input.metadata } };
      return { isError: false, result: { details: { tasks: [structuredClone(task)] } } };
    }
    return { isError: true, result: { isError: true, details: { error: "unsupported" } } };
  };
}

function manifestFor(skillPaths: string[]): SkillAuthorizationManifest {
  return {
    version: 1,
    entries: skillPaths.map((path, index) => ({
      id: `canonical-library:${path.split("/").at(-2)}/SKILL.md`,
      name: path.split("/").at(-2)!,
      canonicalPath: realpathSync(path),
      scopes: ["root-turn"],
      description: `approved synthetic skill ${index}`,
      version: 1,
    })),
  };
}

async function fixture(t: { after(fn: () => void): void }) {
  const library = mkdtempSync(join(tmpdir(), "orquesta-skill-discovery-"));
  const migrations = writeSkill(library, "database-migrations", "Relational database migrations, schema changes, data backfills, and rollback verification");
  const unauthorized = writeSkill(library, "database-security", "Relational database security, permissions, encryption, and access control");
  const manual = writeSkill(library, "manual-database-guide", "Relational database migration steps for sensitive operations", true);
  const router = await createSkillRouter({ libraryRoot: library, nativeSkillPaths: [] });
  t.after(() => { router.close(); rmSync(library, { recursive: true, force: true }); });
  return { router, migrations, unauthorized, manual };
}

async function initializedAdapter(
  router: Pick<SkillRouter, "recommend" | "resolve">,
  manifest: SkillAuthorizationManifest,
  track: "FAST" | "STANDARD" | "DEEP" = "STANDARD",
) {
  const adapter = createOrquestaAdapter({ router, getAuthorizationManifest: () => manifest });
  const executeTodo = todo();
  const toolContext = context("session-discovery", executeTodo);
  await adapter.handle(toolContext, {
    action: "initialize",
    taskId: 7,
    track,
    kind: "implementation",
    intent: "authorized-execution",
    criteria: [],
  });
  await adapter.handle(toolContext, { action: "transition-phase", taskId: 7, expectedRevision: 0, phase: "execute" });
  return { adapter, toolContext };
}

test("on-demand discovery returns only exact authorized references and uses current task context", async (t) => {
  const { router, migrations, unauthorized, manual } = await fixture(t);
  const manifest = manifestFor([migrations, manual]);
  let routedContext: { stack?: string[]; phase?: string; limit?: number } | undefined;
  const instrumentedRouter = {
    recommend(query: string, options?: { stack?: string[]; phase?: string; limit?: number }) {
      routedContext = options;
      return router.recommend(query, options);
    },
    resolve: router.resolve,
  };
  const { adapter, toolContext } = await initializedAdapter(instrumentedRouter, manifest);
  const result = await adapter.handle(toolContext, {
    action: "discover-skills",
    taskId: 7,
    query: "relational database migrations schema changes data backfills rollback verification",
  });

  assert.equal(result.skillDiscovery?.decision, "recommend");
  assert.equal(result.skillDiscovery?.recommendations.length, 1);
  const [reference] = result.skillDiscovery!.recommendations;
  assert.equal(reference?.id, "canonical-library:database-migrations/SKILL.md");
  assert.equal(reference?.path, realpathSync(migrations));
  assert.equal("body" in (reference ?? {}), false);
  assert.ok(!JSON.stringify(result.skillDiscovery).includes("Private synthetic skill body"));
  assert.deepEqual(routedContext?.stack, ["STANDARD", "implementation", "authorized-execution"]);
  assert.equal(routedContext?.phase, "execute");
  assert.equal(routedContext?.limit, 5);
  assert.ok(router.discover().some((skill) => skill.canonicalPath === realpathSync(unauthorized)));
  assert.ok(router.discover().some((skill) => skill.canonicalPath === realpathSync(manual)));
});

test("discovery abstains on repeat, suppresses successfully read paths, and enforces per-task budgets", async (t) => {
  const { router, migrations } = await fixture(t);
  const { adapter, toolContext } = await initializedAdapter(router, manifestFor([migrations]));
  const discover = (query: string) => adapter.handle(toolContext, { action: "discover-skills", taskId: 7, query });

  const first = await discover("relational database migrations schema changes data backfills rollback verification");
  assert.equal(first.skillDiscovery?.decision, "recommend");
  const repeated = await discover("relational database migrations schema changes data backfills rollback verification");
  assert.equal(repeated.skillDiscovery?.decision, "abstain");
  assert.equal(repeated.skillDiscovery?.recommendations.length, 0);

  adapter.observeToolResult("session-discovery", {
    toolCallId: "read-skill-1",
    toolName: "read",
    isError: false,
    input: { path: realpathSync(migrations) },
  }, currentRevision, "ws-test");
  const afterRead = await discover("database migration rollback verification schema backfill");
  assert.equal(afterRead.skillDiscovery?.decision, "abstain");
  assert.match(afterRead.skillDiscovery?.reason ?? "", /no new relevant skill/u);

  const next = await discover("database migration rollback verification schema backfill");
  assert.equal(next.skillDiscovery?.decision, "abstain");
  await discover("database migration schema and rollback verification");
  const exhausted = await discover("database migration schema and rollback verification");
  assert.match(exhausted.skillDiscovery?.reason ?? "", /budget is exhausted/u);
});

test("FAST phase transitions expose current state without automatically routing skills", async (t) => {
  const { router, migrations } = await fixture(t);
  let routerCalls = 0;
  const observedRouter = {
    recommend: (...args: Parameters<typeof router.recommend>) => {
      routerCalls += 1;
      return router.recommend(...args);
    },
    resolve: router.resolve,
  };
  const { adapter, toolContext } = await initializedAdapter(observedRouter, manifestFor([migrations]), "FAST");
  const transition = await adapter.handle(toolContext, { action: "transition-phase", taskId: 7, expectedRevision: 1, phase: "verify" });
  assert.equal(transition.state?.phase, "verify");
  assert.equal(transition.state?.track, "FAST");
  assert.equal(routerCalls, 0, "phase transitions do not trigger discovery or BM25 work");
});

test("discovery works without task state when available, but fails closed without authorization", async (t) => {
  const { router, migrations } = await fixture(t);
  const uninitialized = createOrquestaAdapter({ router, getAuthorizationManifest: () => manifestFor([migrations]) });
  const noStateContext = context("session-empty", todo());
  const noState = await uninitialized.handle(noStateContext, {
    action: "discover-skills",
    query: "relational database migrations schema changes data backfills rollback verification",
  });
  assert.equal(noState.skillDiscovery?.decision, "recommend");
  assert.equal(noState.skillDiscovery?.recommendations[0]?.name, "database-migrations");

  const readerUnavailable = await uninitialized.handle({ ...noStateContext, nativeReaderAvailable: false }, {
    action: "discover-skills",
    query: "relational database migrations schema changes data backfills rollback verification",
  });
  assert.equal(readerUnavailable.skillDiscovery?.decision, "abstain");
  assert.match(readerUnavailable.skillDiscovery?.reason ?? "", /native reader is unavailable/u);

  const deniedAdapter = createOrquestaAdapter({ router, getAuthorizationManifest: () => undefined });
  const deniedWithoutTask = await deniedAdapter.handle(noStateContext, {
    action: "discover-skills",
    query: "relational database migrations schema changes data backfills rollback verification",
  });
  assert.equal(deniedWithoutTask.skillDiscovery?.decision, "abstain");

  const { adapter, toolContext } = await initializedAdapter(router, { version: 1, entries: [] });
  const denied = await adapter.handle(toolContext, { action: "discover-skills", taskId: 7, query: "relational database migrations schema changes data backfills rollback verification" });
  assert.equal(denied.skillDiscovery?.decision, "abstain");
  assert.equal(denied.skillDiscovery?.recommendations.length, 0);

  const invalidQuery = await adapter.handle(toolContext, { action: "discover-skills", taskId: 7, query: "x".repeat(513) });
  assert.equal(invalidQuery.skillDiscovery?.decision, "abstain");
  assert.equal(invalidQuery.skillDiscovery?.recommendations.length, 0);
  assert.equal(migrations.length > 0, true);
});
