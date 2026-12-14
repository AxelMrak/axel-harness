import type {
  SkillMetadata,
  SkillRouter,
} from "../skills/types.ts";
import {
  registerPiRootSkillActivationHook,
} from "./pi-skill-adapter.ts";
import type { PiBeforeAgentStartApi } from "./pi-skill-adapter.ts";
import type { SkillAuthorizationManifest } from "./authorization.ts";
import {
  registerPiSubagentSkillOverrideHook,
  type PiSubagentSkillAgentPolicy,
} from "./pi-adapter.ts";
import type { PiToolCallApi } from "./pi-adapter.ts";

export interface OrquestaRegistrationOptions {
  router: Pick<SkillRouter, "recommend" | "resolve">;
  getAuthorizationManifest: () => SkillAuthorizationManifest | undefined;
  resolveAgentPolicy?: (agentName: string, skill: SkillMetadata, input: Record<string, unknown>, context: unknown) => PiSubagentSkillAgentPolicy | undefined | Promise<PiSubagentSkillAgentPolicy | undefined>;
  context?: { workspaceId?: string; revision?: string; track?: string; phase?: string };
}

/**
 * Registers Orquesta skill adapters as Pi extensions.
 *
 * This is a reversible, opt-in registration. It does not modify ~/.pi settings
 * until an operator-approved config diff is applied. The host is responsible
 * for installing these as Pi extension hooks via its normal extension loading
 * mechanism.
 */
export function registerOrquestaPiExtensions(
  rootBeforeAgentStartApi: PiBeforeAgentStartApi,
  subagentToolCallApi: PiToolCallApi,
  options: OrquestaRegistrationOptions,
): { dispose: () => void } {
  const disposeRoot = registerPiRootSkillActivationHook(
    rootBeforeAgentStartApi,
    options.router,
    options.getAuthorizationManifest,
    options.context,
  );

  let disposeSubagent: (() => void) | undefined;
  if (options.resolveAgentPolicy) {
    disposeSubagent = registerPiSubagentSkillOverrideHook(
      subagentToolCallApi,
      options.router,
      options.resolveAgentPolicy,
      options.getAuthorizationManifest,
    );
  }

  return {
    dispose: () => {
      disposeRoot();
      disposeSubagent?.();
    },
  };
}

export type {
  SkillAuthorizationManifest,
  PiSubagentSkillAgentPolicy,
};
