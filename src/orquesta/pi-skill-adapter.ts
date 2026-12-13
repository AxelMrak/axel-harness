import { realpathSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import type { SkillMetadata, SkillRouter } from "../skills/types.ts";
import {
  evaluateAuthorization,
  type SkillAuthorizationManifest,
} from "./authorization.ts";

const MAX_PROMPT_CHARS = 16_384;
const MAX_SKILL_NAME_CHARS = 128;
const MAX_SKILL_DESCRIPTION_CHARS = 1_024;
const MAX_SKILL_PATH_CHARS = 4_096;

interface PiPromptSkill {
  name: string;
  description: string;
  filePath: string;
  baseDir: string;
  sourceInfo: {
    path: string;
    source: string;
    scope: "user" | "project" | "temporary";
    origin: "package" | "top-level";
    baseDir?: string;
  };
  disableModelInvocation: boolean;
}

interface PromptOptions {
  forceSystemPrompt?: string;
  selectedTools: string[];
  hiddenTools?: string[];
  skills: PiPromptSkill[];
  sections: Record<string, string | undefined>;
}

interface BeforeAgentStartEvent {
  type: "before_agent_start";
  messageType: "user" | "custom";
  prompt?: string;
  systemPromptOptions: PromptOptions;
}

export interface PiBeforeAgentStartContext {
  signal?: AbortSignal;
}

export interface PiBeforeAgentStartApi {
  on(event: "before_agent_start", handler: (event: BeforeAgentStartEvent, context: PiBeforeAgentStartContext) => void): () => void;
}

function aborted(context: PiBeforeAgentStartContext): boolean {
  return context.signal?.aborted === true;
}

function canonicalModelInvocableSkill(
  router: Pick<SkillRouter, "recommend" | "resolve">,
  prompt: string,
): SkillMetadata | undefined {
  const recommendation = router.recommend(prompt);
  const selected = recommendation.decision === "recommend" ? recommendation.selected : undefined;
  if (!selected || selected.duplicateName) return undefined;

  const candidate = selected.skill;
  if (
    candidate.source !== "canonical-library" ||
    candidate.disableModelInvocation ||
    (candidate.nativeInvocation !== "enabled" && candidate.nativeInvocation !== "not-discovered") ||
    candidate.name.length === 0 || candidate.name.length > MAX_SKILL_NAME_CHARS ||
    candidate.description.length === 0 || candidate.description.length > MAX_SKILL_DESCRIPTION_CHARS ||
    candidate.canonicalPath.length === 0 ||
    candidate.canonicalPath.length > MAX_SKILL_PATH_CHARS || !isAbsolute(candidate.canonicalPath)
  ) return undefined;

  // For a root-turn activation, not-discovered means absent from Pi's static skill paths. The
  // canonical library and explicit disable-model-invocation flag remain the authorization gates.
  const resolution = router.resolve(candidate.id);
  const discovered = candidate.nativeInvocation === "enabled";
  const expectedStatus = discovered ? "resolved" : "manual-only";
  const expectedRestriction = discovered ? "none" : "manual-only";
  const skill = resolution.skill;
  if (
    selected.invocationRestriction !== expectedRestriction ||
    resolution.status !== expectedStatus ||
    resolution.invocationRestriction !== expectedRestriction ||
    !skill ||
    skill.id !== candidate.id ||
    skill.name !== candidate.name ||
    skill.source !== "canonical-library" ||
    skill.disableModelInvocation ||
    skill.nativeInvocation !== candidate.nativeInvocation ||
    skill.canonicalPath !== candidate.canonicalPath ||
    resolution.canonicalPath !== candidate.canonicalPath
  ) return undefined;

  try {
    if (realpathSync(candidate.canonicalPath) !== candidate.canonicalPath) return undefined;
  } catch {
    return undefined;
  }
  return skill;
}

function toPiSkill(skill: SkillMetadata): PiPromptSkill {
  const filePath = skill.canonicalPath;
  const baseDir = dirname(filePath);
  return {
    name: skill.name,
    description: skill.description,
    filePath,
    baseDir,
    sourceInfo: {
      path: filePath,
      source: "orquesta-root-task",
      scope: "user",
      origin: "top-level",
      baseDir,
    },
    disableModelInvocation: false,
  };
}

export function registerPiRootSkillActivationHook(
  pi: PiBeforeAgentStartApi,
  router: Pick<SkillRouter, "recommend" | "resolve">,
  getAuthorizationManifest: () => SkillAuthorizationManifest | undefined,
  _context?: { workspaceId?: string; revision?: string; track?: string; phase?: string },
): () => void {
  return pi.on("before_agent_start", (event, context) => {
    if (
      event.messageType !== "user" ||
      event.prompt === undefined ||
      event.prompt.trim().length === 0 ||
      event.prompt.length > MAX_PROMPT_CHARS ||
      aborted(context)
    ) return;

    const options = event.systemPromptOptions;
    if (
      options.forceSystemPrompt !== undefined ||
      Object.hasOwn(options.sections, "skills") ||
      !["read", "bash"].some((tool) => options.selectedTools.includes(tool) && !options.hiddenTools?.includes(tool)) ||
      options.skills.some((skill) => typeof skill?.name !== "string")
    ) return;

    const selected = canonicalModelInvocableSkill(router, event.prompt);
    if (!selected) return;
    const key = selected.name.toLocaleLowerCase("en-US");
    if (options.skills.some((skill) => skill.name.toLocaleLowerCase("en-US") === key)) return;

    const manifest = getAuthorizationManifest();
    const authorization = manifest
      ? evaluateAuthorization(
          manifest,
          selected.id,
          selected.name,
          selected.canonicalPath,
          "root-turn",
          selected,
          {
            workspaceId: _context?.workspaceId,
            revision: _context?.revision,
            track: _context?.track,
            phase: _context?.phase,
          },
        )
      : { authorized: false, reason: "no authorization manifest configured" };

    if (!authorization.authorized) return;

    options.skills = [...options.skills, toPiSkill(selected)];
  });
}
