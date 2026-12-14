# Orquesta Authorization Proposal

## Scope

Operator-owned persistent per-skill authorization manifest shared by root-turn and child-subagent activation boundaries. Default-deny, exact skill identity (no wildcards), fail closed.

## Manifest schema

File: `.pi/orquesta-authorization.json`

```
{
  "version": 1,
  "entries": [
    {
      "id": "<canonical-library:scope/file/SKILL.md>",
      "name": "<skill-name>",
      "canonicalPath": "<realpath-to-SKILL.md>",
      "scopes": ["root-turn" | "child-subagent", ...],
      "source": "canonical-library",
      "nativeInvocation": "enabled" | "not-discovered",
      "invocationRestriction": "none" | "manual-only",
      "description": "<human-readable justification>",
      "version": <positive integer>,
      "createdAt": "<ISO-8601>",
      "updatedAt": "<ISO-8601>",
      "expiresAt?": "<ISO-8601 optional>"
    },
    ...
  ]
}
```

## Evaluator

Pure TypeScript: `src/orquesta/authorization.ts`

- `evaluateAuthorization(manifest, skillId, skillName, canonicalPath, scope, context)` → `{ authorized, entry, reason }`
- Fail closed: unknown skill, missing manifest, wrong scope, expired, wrong source, or wrong nativeInvocation/invocationRestriction all deny.
- Exact match on `id`, `name`, AND `canonicalPath`. No wildcards, no prefix matching, no name-only authorization.
- Context (`workspaceId`, `revision`, `track`, `phase`) is provenance only — it never grants authority by itself.

## Batch authorization proposal

### 43 model-invocable canonical-library candidates (eligible after exclusions)

These 43 skills passed the catalog auditor: canonical-library source, `nativeInvocation` of `enabled` or `not-discovered`, not excluded, not disabled-model-invocation, trusted scope. Each requires an operator-owned grant before activation:

| # | Skill identity (exact) | Scope(s) proposed | Justification |
|---|---|---|---|
| 1 | `canonical-library:accessible-form/SKILL.md` | root-turn | Accessibility forms guidance |
| 2 | `canonical-library:web-dialog/SKILL.md` | root-turn | Accessible dialogs |
| 3 | `canonical-library:data-migration/SKILL.md` | root-turn | DB migrations |
| 4–43 | [43 candidates total] | root-turn / child-subagent | To be enumerated by operator review |

**Action required**: Operator must review and approve each skill ID, canonical path, and scope before any entry is added to the manifest. No bulk authorization.

### 149 non-excluded manual-only skills

Historical provenance review: These skills carry `invocationRestriction: "manual-only"` and/or `disableModelInvocation: true` on their canonical path. Per F3 constraints:

- They are discoverable and recommendable by the router.
- They are NOT eligible for model-invocable activation under the Orquesta adapter.
- No bulk conversion to model-invocable without explicit operator approval per skill.

### What requires operator approval before production

1. Any entry in `.pi/orquesta-authorization.json`
2. Any skill moved from manual-only to enabled
3. Any change to the default-deny evaluator behavior

### What does NOT require production changes

- Root-turn and child-subagent adapters are registered as Pi extensions by the host, not by Orquesta. No `~/.pi/settings.json` change is made by this proposal.
- Manifest file is created only when the operator authorizes the first skill.

## Integration

- Root-turn hook: `registerPiRootSkillActivationHook(pi, router, getAuthorizationManifest, context)` — manifest required, default-deny.
- Child-subagent hook: `registerPiSubagentSkillOverrideHook(pi, router, resolveAgentPolicy, getAuthorizationManifest)` — manifest required, default-deny.

## Migration decision

No permanent migration of the 43 eligible static-path omissions. Settings, symlinks, and flags remain unchanged until a concrete always-on need and operator approval exist.
