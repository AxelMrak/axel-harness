import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { validateManifest, reconcileManifest } from "./authorization.ts";
import {
  createOrquestaAdapter,
  createOrquestaToolDefinition,
  registerPiToolResultObserver,
  registerPiUserMessageObserver,
} from "./pi-adapter.ts";
import { registerOrquestaPiExtensions } from "./pi-registration.ts";
import { createHostConfirmation } from "./pi-confirmation.ts";
import { captureRevision, shouldCaptureToolResult } from "./pi-revision.ts";
import { createSkillRouter } from "../skills/router.ts";

const parameters = (Type: any) => Type.Object({
  action: Type.String({ enum: ["initialize", "read", "list-observed", "discover-skills", "change-track", "transition-phase", "set-outcome", "sync-revision", "record-evidence", "finish"] }),
  taskId: Type.Optional(Type.Integer({ minimum: 1 })), query: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
  expectedRevision: Type.Optional(Type.Integer({ minimum: 0 })), track: Type.Optional(Type.String({ enum: ["FAST", "STANDARD", "DEEP"] })),
  kind: Type.Optional(Type.String({ enum: ["implementation", "debugging", "research", "review", "other", "executable-check", "research-source", "review-finding", "human-attestation"] })),
  intent: Type.Optional(Type.String({ enum: ["advisory", "planning", "authorized-execution"] })),
  phase: Type.Optional(Type.String({ enum: ["intake", "plan", "execute", "verify", "deliver"] })),
  outcome: Type.Optional(Type.String({ enum: ["active", "paused", "blocked", "partial"] })),
  reasonCode: Type.Optional(Type.String()), reason: Type.Optional(Type.Object({ code: Type.String(), evidenceIds: Type.Optional(Type.Array(Type.String())) })),
  criteria: Type.Optional(Type.Array(Type.Object({ id: Type.String(), evidenceKinds: Type.Array(Type.String()) }))),
  evidenceId: Type.Optional(Type.String()), criterionId: Type.Optional(Type.String()),
  result: Type.Optional(Type.String({ enum: ["satisfies", "does-not-satisfy", "informational"] })), sourceRef: Type.Optional(Type.String()),
}, { additionalProperties: true });

export interface PiHostOptions {
  harnessRoot?: string;
  agentDir?: string;
  libraryRoot?: string;
  manifestPath?: string;
  piPackageRoot?: string;
  loadChildPolicy?: () => Promise<any>;
  logger?: Pick<Console, "info" | "warn" | "error">;
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Registers Orquesta against Pi's extension API. Setup failures remain fail-closed and retryable on reload. */
export async function registerOrquestaHost(pi: any, options: PiHostOptions = {}): Promise<{ dispose(): void }> {
  const logger = options.logger ?? console;
  const agentDir = options.agentDir ?? join(homedir(), ".pi", "agent");
  const libraryRoot = options.libraryRoot ?? join(homedir(), ".agents", "library");
  const manifestPath = options.manifestPath ?? join(agentDir, "orquesta-authorization.json");
  const piPackageRoot = options.piPackageRoot;
  if (!piPackageRoot) throw new Error("Pi package root is required by the deployment loader");

  let router: Awaited<ReturnType<typeof createSkillRouter>>;
  try {
    router = await createSkillRouter({ libraryRoot, watch: true });
  } catch (error) {
    logger.error(`[orquesta] startup failed: ${message(error)}`);
    throw error;
  }

  const cleanup: Array<() => void> = [() => router.close()];
  try {
  let manifestDiagnostic: string | undefined;
  const getAuthorizationManifest = () => {
    try {
      const value = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (!validateManifest(value)) throw new Error("schema validation failed");
      manifestDiagnostic = undefined;
      return value;
    } catch (error) {
      const detail = `${manifestPath}: ${message(error)}`;
      if (manifestDiagnostic !== detail) {
        logger.warn(`[orquesta] authorization manifest unavailable or invalid (${detail}); eligible skills remain unauthorized until it is repaired`);
        manifestDiagnostic = detail;
      }
      return undefined;
    }
  };
  const snapshot = router.reconcile();
  logger.info(`[orquesta] catalog ready: ${router.discover().length} skills; drift ${snapshot.newSkills.length}/${snapshot.removedSkills.length}/${snapshot.changedSkills.length}`);
  const auth = reconcileManifest(getAuthorizationManifest(), router.discover());
  if (auth.unauthorizedNew.length) logger.warn(`[orquesta] unauthorized eligible skills: ${auth.unauthorizedNew.length}`);

  const adapter = createOrquestaAdapter({ router, getAuthorizationManifest });
  const sessionKey = (ctx: any) => ctx.sessionManager.getSessionId();
  const workspaceId = (ctx: any) => `ws-${createHash("sha256").update(realpathSync(ctx.cwd)).digest("hex").slice(0, 40)}`;
  const revision = (ctx: any) => captureRevision(ctx.cwd, pi.version ?? "1.8.0");
  const confirmation = createHostConfirmation();
  const observerContext = { sessionKey, workspaceId, revision };
  const filterToolResults = {
    on: (event: string, handler: (event: any, ctx: any) => void) => pi.on(event, (entry: any, ctx: any) => {
      if (shouldCaptureToolResult(entry.toolName)) handler(entry, ctx);
    }),
  };
  const stopToolResults = registerPiToolResultObserver(filterToolResults, adapter, observerContext);
  cleanup.push(stopToolResults);
  const stopUserMessages = registerPiUserMessageObserver(pi, adapter, observerContext, confirmation.observe);
  cleanup.push(stopUserMessages);
  const stopExtensionInputInvalidation = pi.on("input", (event: any, ctx: any) => {
    if (event.source === "extension") confirmation.observe("", ctx, event);
  });
  cleanup.push(stopExtensionInputInvalidation);

  const require = createRequire(join(realpathSync(piPackageRoot), "package.json"));
  const { Type } = require("typebox");
  pi.registerTool(createOrquestaToolDefinition(parameters(Type), adapter, async (ctx: any, action: any) => {
    const authorization = await confirmation.authorize(ctx, action);
    return {
      sessionKey: sessionKey(ctx), workspaceId: workspaceId(ctx), currentRevision: revision(ctx),
      nativeReaderAvailable: ctx.tools.some((tool: any) => tool.name === "read"),
      authorization,
      validateAuthorization: async (task: any, requested: any) => confirmation.validateAuthorization(ctx, task, requested, authorization),
      executeTodo: (command: unknown) => ctx.executeTool("todo", command),
    };
  }));

  let childPolicy: any;
  try { childPolicy = await (options.loadChildPolicy?.() ?? Promise.resolve(undefined)); }
  catch (error) { logger.warn(`[orquesta] child policy unavailable; child skill activation disabled: ${message(error)}`); }

  const safetyNetPath = join(agentDir, "npm", "node_modules", "cc-safety-net", "dist", "pi", "index.js");
  const safetyNetConfigured = () => {
    try {
      const settings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
      return Array.isArray(settings.packages) && settings.packages.some((item: any) => item === "npm:cc-safety-net" || item?.source === "npm:cc-safety-net");
    } catch { return false; }
  };
  let safetyRegistration: { dispose(): void } | undefined;
  let safetySession: string | undefined;
  const disposeSkills = registerOrquestaPiExtensions(pi, pi, {
    router, getAuthorizationManifest,
    ...(childPolicy ? { resolveAgentPolicy: async (agentName: string, skill: any, input: any, ctx: any) => {
      if (!ctx || typeof ctx.isProjectTrusted !== "function") return undefined;
      const hostModels = ctx.modelRegistry.getAll();
      const result = await childPolicy.resolveSubagentLaunchContract({
        agent: agentName, task: typeof input.task === "string" ? input.task : "", cwd: input.cwd ?? ctx.cwd,
        agentScope: input.options?.agentScope ?? input.agentScope ?? "both", projectTrusted: ctx.isProjectTrusted(),
        context: "fresh", skill: [skill.name],
        ...(ctx.model ? { parentModel: { provider: ctx.model.provider, id: ctx.model.id } } : {}),
        availableModels: hostModels.map((model: any) => ({ provider: model.provider, id: model.id, reasoning: model.reasoning })),
        knownProviders: () => [...new Set(hostModels.map((model: any) => model.provider))],
        scopedModelIds: ctx.scopedModels.map((model: any) => `${model.provider}/${model.id}`), artifacts: false,
      });
      if (!result.ok) return undefined;
      let matching = false;
      try { matching = result.contract.skills.resolved.some((item: any) => item.name === skill.name && realpathSync(item.path) === realpathSync(skill.canonicalPath)); }
      catch { return undefined; }
      const id = sessionKey(ctx);
      return { inheritSkills: result.contract.inheritSkills, effectiveContext: result.contract.context,
        canResolveSkill: matching && safetySession === id && !!safetyRegistration && safetyNetConfigured() && existsSync(safetyNetPath) && result.contract.tools.effectiveAllowlist.includes("read") };
    } } : {}),
  });
  cleanup.push(() => disposeSkills.dispose());
  const stopLifecycle = pi.on("session_start", (_event: unknown, ctx: any) => {
    safetyRegistration?.dispose(); safetyRegistration = undefined; safetySession = undefined;
    const id = sessionKey(ctx);
    if (!id) return;
    if (!childPolicy?.registerRequiredChildExtensions) {
      if (childPolicy) logger.warn("[orquesta] required-child extension registration is unavailable; child skill activation disabled");
      return;
    }
    if (!safetyNetConfigured()) {
      logger.warn("[orquesta] cc-safety-net is not enabled in agent settings; child skill activation disabled");
      return;
    }
    if (!existsSync(safetyNetPath)) {
      logger.warn(`[orquesta] configured cc-safety-net extension is missing at ${safetyNetPath}; child skill activation disabled`);
      return;
    }
    try {
      safetyRegistration = childPolicy.registerRequiredChildExtensions({ sessionId: id, extensions: [{ id: "cc-safety-net", path: safetyNetPath }], requireForAllRunners: true });
      safetySession = id;
    } catch (error) { logger.warn(`[orquesta] child safety-net registration failed; child skill activation disabled: ${message(error)}`); }
  });
  cleanup.push(stopLifecycle);
  // Pi 1.8 awaits the factory but does not retain its return value.
  const dispose = () => {
    for (const release of cleanup.splice(0).reverse()) {
      try { release(); } catch (error) { logger.warn(`[orquesta] shutdown cleanup failed: ${message(error)}`); }
    }
  };
  cleanup.push(pi.on("session_shutdown", dispose), () => { safetyRegistration?.dispose(); safetyRegistration = undefined; safetySession = undefined; });
  return { dispose };
  } catch (error) {
    for (const dispose of cleanup.splice(0).reverse()) {
      try { dispose(); } catch (cleanupError) { logger.warn(`[orquesta] startup cleanup failed: ${message(cleanupError)}`); }
    }
    logger.error(`[orquesta] startup failed: ${message(error)}`);
    throw error;
  }
}

export default async function (pi: any) {
  const agentDir = join(homedir(), ".pi", "agent");
  const current = readFileSync(join(agentDir, "install", "current-version"), "utf8").trim();
  const packageRoot = join(agentDir, "install", "releases", current, "node_modules");
  const piPackageRoot = join(packageRoot, "@earendil-works", "pi-coding-agent");
  return registerOrquestaHost(pi, { piPackageRoot, loadChildPolicy: async () => {
    const { createJiti } = await import(join(packageRoot, "jiti", "lib", "jiti.mjs"));
    const aliases: Record<string, string> = {};
    for (const name of ["pi-coding-agent", "pi-ai", "pi-agent-core", "pi-tui", "pi-schema"]) {
      aliases[`@earendil-works/${name}`] = join(packageRoot, "@earendil-works", name, "dist", "index.js");
    }
    const loader = createJiti(join(agentDir, "npm", "package.json"), { alias: aliases });
    const [policy, requiredChildren] = await Promise.all([
      loader.import("pi-subagents/preflight"), loader.import("pi-subagents/required-child-extensions"),
    ]);
    return { ...policy, ...requiredChildren };
  } });
}
