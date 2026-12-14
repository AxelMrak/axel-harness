import assert from "node:assert/strict";
import test from "node:test";
import {
  registerPiSubagentSkillOverrideHook,
  type PiSubagentSkillAgentPolicy,
  type PiToolCallEvent,
  type PiToolCallApi,
} from "../src/orquesta/pi-adapter.ts";
import type { SkillAuthorizationManifest } from "../src/orquesta/authorization.ts";
import type {
  SkillMetadata,
  SkillRecommendation,
  SkillRecommendationResult,
  SkillResolution,
  SkillRouter,
} from "../src/skills/types.ts";

const skill: SkillMetadata = {
  id: "canonical-library:trusted/skill/SKILL.md",
  name: "trusted-skill",
  description: "A trusted, model-invocable skill.",
  aliases: [],
  tags: [],
  filePath: "/trusted/skill/SKILL.md",
  canonicalPath: "/trusted/skill/SKILL.md",
  scopeId: "canonical-library",
  source: "canonical-library",
  disableModelInvocation: false,
  nativeInvocation: "enabled",
  invocationRestriction: "none",
};

function recommendation(overrides: Partial<SkillRecommendation> = {}): SkillRecommendation {
  return {
    skill,
    score: 1,
    matchedTerms: ["trusted-skill"],
    exactName: true,
    invocationRestriction: "none",
    activationStatus: "not-activated",
    duplicateName: false,
    ...overrides,
  };
}

function makeRouter(options: {
  candidate?: SkillRecommendation;
  decision?: SkillRecommendationResult["decision"];
  resolution?: SkillResolution;
} = {}): Pick<SkillRouter, "recommend" | "resolve"> {
  const selected = options.candidate ?? recommendation();
  return {
    recommend: (_query) => ({
      decision: options.decision ?? "recommend",
      candidates: options.decision === "policy-blocked" || options.decision === "abstain" ? [] : [selected],
      ...(options.decision === "policy-blocked" || options.decision === "abstain" ? {} : { selected }),
      activationStatus: "not-activated",
      reason: "offline test result",
    }),
    resolve: () => options.resolution ?? {
      status: "resolved",
      skill,
      canonicalPath: skill.canonicalPath,
      invocationRestriction: "none",
      activationStatus: "not-activated",
      reason: "offline test resolution",
    },
  };
}

function makePolicy(overrides: Partial<PiSubagentSkillAgentPolicy> = {}): PiSubagentSkillAgentPolicy {
  return {
    inheritSkills: false,
    effectiveContext: "fresh",
    canResolveSkill: true,
    ...overrides,
  };
}

function installObserver(
  router: Pick<SkillRouter, "recommend" | "resolve"> = makeRouter(),
  resolvePolicy: (agentName: string, skill: SkillMetadata, input: Record<string, unknown>, context: unknown) => PiSubagentSkillAgentPolicy | undefined | Promise<PiSubagentSkillAgentPolicy | undefined> = () => makePolicy(),
  manifest = {
    version: 1,
    entries: [
      {
        id: skill.id,
        name: skill.name,
        canonicalPath: skill.canonicalPath,
        scopes: ["child-subagent"],
        source: "canonical-library",
        nativeInvocation: "enabled",
        invocationRestriction: "none",
        description: "Test trusted skill",
        version: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
  } as unknown as SkillAuthorizationManifest,
) {
  let handler: ((event: PiToolCallEvent, context: unknown) => void | Promise<void>) | undefined;
  const pi = {
    on(event: "tool_call", callback: (event: PiToolCallEvent) => void | Promise<void>) {
      assert.equal(event, "tool_call");
      handler = callback;
      return () => { handler = undefined; };
    },
  } as unknown as PiToolCallApi;
  const dispose = registerPiSubagentSkillOverrideHook(pi, router, resolvePolicy, () => manifest);
  return {
    dispose,
    invoke: async (event: PiToolCallEvent, context?: unknown) => {
      assert.ok(handler, "observer is registered");
      await handler(event, context);
    },
  };
}

function childCall(input: Record<string, unknown> = {}): PiToolCallEvent {
  return {
    toolName: "subagent",
    toolCallId: "call-1",
    input: { agent: "worker", task: "Implement the existing planned change", ...input },
  };
}

test("opt-in observer attaches one resolved skill to an existing fresh child call", async () => {
  const observer = installObserver();
  const call = childCall({ options: { toolBudget: { hard: 4 } } });

  await observer.invoke(call);

  assert.deepEqual(call.input.options, {
    toolBudget: { hard: 4 },
    context: "fresh",
    skill: [skill.name],
  });
  observer.dispose();
});

test("observer can inject an explicitly authorized library-only skill after host path attestation", async () => {
  const libraryOnly = { ...skill, nativeInvocation: "not-discovered" as const, invocationRestriction: "manual-only" as const };
  const candidate = recommendation({ skill: libraryOnly, invocationRestriction: "manual-only" });
  const router = makeRouter({ candidate, resolution: {
    status: "manual-only",
    skill: libraryOnly,
    canonicalPath: libraryOnly.canonicalPath,
    invocationRestriction: "manual-only",
    activationStatus: "not-activated",
    reason: "resolved from the child agent skill path",
  } });
  const observer = installObserver(router);
  const call = childCall();

  await observer.invoke(call);

  assert.deepEqual(call.input.options, { context: "fresh", skill: [libraryOnly.name] });
  observer.dispose();
});

test("observer awaits effective host policy resolution with the original call and context", async () => {
  const hostContext = { cwd: "/trusted/workspace", isProjectTrusted: true };
  let received: { agentName: string; input: Record<string, unknown>; context: unknown } | undefined;
  const observer = installObserver(makeRouter(), async (agentName, _skill, input, context) => {
    await Promise.resolve();
    received = { agentName, input, context };
    return makePolicy();
  });
  const call = childCall({ options: { agentScope: "user" } });

  await observer.invoke(call, hostContext);

  assert.equal(received?.agentName, "worker");
  assert.equal(received?.input, call.input);
  assert.equal(received?.context, hostContext);
  assert.deepEqual(call.input.options, {
    agentScope: "user",
    context: "fresh",
    skill: [skill.name],
  });
  observer.dispose();
});

test("observer does not create or launch children", async () => {
  const observer = installObserver();
  const call = childCall();

  await observer.invoke(call);

  assert.equal(call.input.agent, "worker");
  assert.equal(call.input.task, "Implement the existing planned change");
  assert.equal("workflow" in call.input, false);
  observer.dispose();
});

test("observer preserves explicit skill choices and non-fresh context", async () => {
  const observer = installObserver();
  const explicitSkill = childCall({ options: { skill: ["operator-choice"] } });
  const forked = childCall({ options: { context: "fork" } });

  await observer.invoke(explicitSkill);
  await observer.invoke(forked);

  assert.deepEqual(explicitSkill.input.options, { skill: ["operator-choice"] });
  assert.deepEqual(forked.input.options, { context: "fork" });
  observer.dispose();
});

test("observer only handles direct subagent task launches", async () => {
  const observer = installObserver();
  const otherTool = { ...childCall(), toolName: "bash" };
  const nested = { ...childCall(), parentToolCallId: "parent/1" };
  const action = childCall({ action: "status" });
  const workflow = childCall({ workflow: "existing-workflow" });

  await observer.invoke(otherTool);
  await observer.invoke(nested);
  await observer.invoke(action);
  await observer.invoke(workflow);

  for (const event of [otherTool, nested, action, workflow]) {
    assert.equal(event.input.options, undefined);
  }
  observer.dispose();
});

test("observer fails closed for manual-only, duplicate, excluded, or unresolved skills", async () => {
  const cases = [
    makeRouter({ candidate: recommendation({ invocationRestriction: "manual-only" }) }),
    makeRouter({ candidate: recommendation({ duplicateName: true }) }),
    makeRouter({ decision: "policy-blocked" }),
    makeRouter({ resolution: {
      status: "manual-only",
      skill: { ...skill, disableModelInvocation: true, nativeInvocation: "manual-only", invocationRestriction: "manual-only" },
      invocationRestriction: "manual-only",
      activationStatus: "not-activated",
      reason: "manual-only",
    } }),
  ];

  for (const router of cases) {
    const observer = installObserver(router);
    const call = childCall();
    await observer.invoke(call);
    assert.equal(call.input.options, undefined);
    observer.dispose();
  }
});

test("observer requires a fresh, skill-isolated agent that can resolve the canonical path", async () => {
  for (const policy of [
    makePolicy({ inheritSkills: true }),
    makePolicy({ effectiveContext: "fork" }),
    makePolicy({ canResolveSkill: false }),
    undefined,
  ]) {
    const observer = installObserver(makeRouter(), () => policy);
    const call = childCall();
    await observer.invoke(call);
    assert.equal(call.input.options, undefined);
    observer.dispose();
  }
});

test("observer skips empty task text", async () => {
  const observer = installObserver();
  const call = childCall({ task: "  " });

  await observer.invoke(call);

  assert.equal(call.input.options, undefined);
  observer.dispose();
});

test("observer rejects a non-fresh host attestation even when the call requests fresh context", async () => {
  const observer = installObserver(makeRouter(), () => makePolicy({ effectiveContext: "fork" }));
  const call = childCall({ options: { context: "fresh" } });

  await observer.invoke(call);

  assert.deepEqual(call.input.options, { context: "fresh" });
  observer.dispose();
});
