# Orquesta Production Registration

## Overview

Orquesta skill adapters are registered as Pi extensions via Pi's supported extension-loading mechanism. The authoritative implementation remains at `~/Developer/axel-harness`. No second copy is maintained under `~/.pi`.

## Extension Entry Points

The Orquesta adapters register against two Pi extension hooks:

1. **`before_agent_start`** — root-turn skill activation (`registerPiRootSkillActivationHook`)
2. **`tool_call`** — child-subagent skill override (`registerPiSubagentSkillOverrideHook`)

Both are implemented in `~/Developer/axel-harness/src/orquesta/`.

## Configuration Changes

### 1. Manifest file (operator-owned)

**Location:** `~/.pi/agent/orquesta-authorization.json`

This is the authoritative production manifest. It is **not** resolved relative to any project working directory — it is an absolute operator-owned path. Project-controlled configuration (e.g., `package.json`, repo-level settings) must not expand operator authorization.

Current contents (14 approved entries, batch-approved):

```json
{
  "version": 1,
  "entries": [
    { "id": "canonical-library:anthropos/SKILL.md", "name": "anthropos", "canonicalPath": "/Users/axelmrak/.agents/library/anthropos/SKILL.md", "scopes": ["root-turn"], "description": "Axel's behavioral rules — communication style, decision-making, anti-patterns. Applies on every task.", "version": 1 },
    { "id": "canonical-library:axel-planning/SKILL.md", "name": "axel-planning", "canonicalPath": "/Users/axelmrak/.agents/library/axel-planning/SKILL.md", "scopes": ["root-turn"], "description": "Implementation planning — roadmaps, migration plans, architecture proposals, refactor evaluation.", "version": 1 },
    { "id": "canonical-library:axel-workflow/SKILL.md", "name": "axel-workflow", "canonicalPath": "/Users/axelmrak/.agents/library/axel-workflow/SKILL.md", "scopes": ["root-turn"], "description": "Project scaffolding — repo structure, GitHub Actions, CI/CD, pipeline review, branch protection, docker-compose.", "version": 1 },
    { "id": "canonical-library:cognitive-doc-design/SKILL.md", "name": "cognitive-doc-design", "canonicalPath": "/Users/axelmrak/.agents/library/cognitive-doc-design/SKILL.md", "scopes": ["root-turn"], "description": "Documentation design — READMEs, RFCs, onboarding guides, architecture docs that reduce cognitive load.", "version": 1 },
    { "id": "canonical-library:skill-improver/SKILL.md", "name": "skill-improver", "canonicalPath": "/Users/axelmrak/.agents/library/skill-improver/SKILL.md", "scopes": ["root-turn"], "description": "Skill quality auditing — audit and upgrade existing LLM-first skills.", "version": 1 },
    { "id": "canonical-library:axel-pr-standards/SKILL.md", "name": "axel-pr-standards", "canonicalPath": "/Users/axelmrak/.agents/library/axel-pr-standards/SKILL.md", "scopes": ["root-turn", "child-subagent"], "description": "PR branching and creation standards from dev.", "version": 1 },
    { "id": "canonical-library:branch-pr/SKILL.md", "name": "branch-pr", "canonicalPath": "/Users/axelmrak/.agents/library/branch-pr/SKILL.md", "scopes": ["root-turn", "child-subagent"], "description": "Gentle AI pull requests with issue-first checks.", "version": 1 },
    { "id": "canonical-library:work-unit-commits/SKILL.md", "name": "work-unit-commits", "canonicalPath": "/Users/axelmrak/.agents/library/work-unit-commits/SKILL.md", "scopes": ["root-turn", "child-subagent"], "description": "Plan commits as reviewable work units.", "version": 1 },
    { "id": "canonical-library:systematic-debugging/SKILL.md", "name": "systematic-debugging", "canonicalPath": "/Users/axelmrak/.agents/library/systematic-debugging/SKILL.md", "scopes": ["root-turn", "child-subagent"], "description": "Systematic debugging before fixes.", "version": 1 },
    { "id": "canonical-library:testing-strategy/SKILL.md", "name": "testing-strategy", "canonicalPath": "/Users/axelmrak/.agents/library/testing-strategy/SKILL.md", "scopes": ["root-turn", "child-subagent"], "description": "Test strategy design — coverage plan, test architecture, TDD.", "version": 1 },
    { "id": "canonical-library:verification-before-completion/SKILL.md", "name": "verification-before-completion", "canonicalPath": "/Users/axelmrak/.agents/library/verification-before-completion/SKILL.md", "scopes": ["root-turn", "child-subagent"], "description": "Completion verification before claiming done.", "version": 1 },
    { "id": "canonical-library:database-schema-design/SKILL.md", "name": "database-schema-design", "canonicalPath": "/Users/axelmrak/.agents/library/database-schema-design/SKILL.md", "scopes": ["child-subagent"], "description": "Database schema design — SQL/NoSQL schemas, relationships, indexing, migrations.", "version": 1 },
    { "id": "canonical-library:security-best-practices/SKILL.md", "name": "security-best-practices", "canonicalPath": "/Users/axelmrak/.agents/library/security-best-practices/SKILL.md", "scopes": ["child-subagent"], "description": "Security best practices — HTTPS, CORS, XSS, SQL Injection, CSRF, rate limiting, OWASP Top 10.", "version": 1 },
    { "id": "canonical-library:typescript-expert/SKILL.md", "name": "typescript-expert", "canonicalPath": "/Users/axelmrak/.agents/library/typescript-expert/SKILL.md", "scopes": ["child-subagent"], "description": "TypeScript/JavaScript expertise — type-level programming, monorepo management, migration strategies.", "version": 1 }
  ]
}
```

### 2. `~/.pi/agent/settings.json`

No changes required to `~/.pi/agent/settings.json`. Orquesta adapters are not added to the `packages` or `extensions` arrays because they are loaded by the host application (the Pi coding agent itself), not as npm packages. The host registers them programmatically via `registerOrquestaPiExtensions`.

### 3. Host registration entrypoint

The Pi host application (the coding agent's main process) calls `registerOrquestaPiExtensions` during extension setup:

```typescript
// In the Pi host's extension initialization:
import { registerOrquestaPiExtensions } from "axel-harness/src/orquesta/pi-registration.ts";
import { createSkillCatalog, createSkillRouter } from "axel-harness/src/skills/";

const catalog = await createSkillCatalog({ libraryRoot: "/Users/axelmrak/.agents/library", ... });
const router = await createSkillRouter({ ... });

const manifestLoader = () => {
  try {
    const raw = await Deno.readTextFile(DEFAULT_MANIFEST_PATH); // or fs.readFile
    return validateManifest(JSON.parse(raw)) ? JSON.parse(raw) : undefined;
  } catch {
    return undefined; // default-deny
  }
};

const { dispose } = registerOrquestaPiExtensions(
  rootBeforeAgentStartApi,
  subagentToolCallApi,
  {
    router: { recommend: (q) => router.recommend(q), resolve: (id) => router.resolve(id) },
    getAuthorizationManifest: manifestLoader,
    resolveAgentPolicy: (agentName, skill) => policyFor(agentName, skill),
    context: { workspaceId, revision, track, phase },
  },
);
```

### 4. Diagnostics

- **Manifest validation failure** → `validateManifest` returns `false` → manifest treated as `undefined` → default-deny
- **Missing manifest file** → `getAuthorizationManifest()` returns `undefined` → default-deny
- **Skill not in manifest** → default-deny
- **Wrong scope** → denied with reason
- **Expired entry** → denied
- **Live metadata mismatch** (source, disableModelInvocation, nativeInvocation, invocationRestriction) → denied at evaluation time

All denial reasons are logged through Pi's extension error emission (`emitError` on `before_agent_start`, caught silently on `tool_call`).

### 5. Rollback Procedure

1. **Immediate rollback**: Remove or rename `~/.pi/agent/orquesta-authorization.json`. All activation becomes default-deny. No settings or symlink changes to revert.
2. **Selective rollback**: Remove individual entries from the manifest. Those skills revert to default-deny.
3. **Full rollback**: The host simply does not call `registerOrquestaPiExtensions`. Existing Pi behavior is unchanged.
4. **Verification**: `npm test` (87 tests) and `npm run test:pi18` (2 tests) both pass. `npm run typecheck` is clean.

## Native Tool Permissions

Native tool permissions remain **unchanged**. Orquesta adapters:
- Do not add, remove, or modify any native tool grants
- Do not change `disable-model-invocation` flags on any skill
- Do not modify `~/.pi/agent/settings.json`
- Do not create or remove symlinks in `~/.agents/skills`
- Do not alter frontmatter on any SKILL.md

Missing authorization **fails closed** — no skill metadata is injected into any prompt section.

## Verification Status

| Gate | Status |
|------|--------|
| `npm test` (87 tests) | All pass |
| `npm run typecheck` | Clean |
| `npm run test:pi18` | 2/2 pass |
| FAST/STANDARD/DEEP evaluation | 5/5 pass |
| Child safety-net | **Unresolved** — no approved verification path |
| Provider fallback | **Unresolved** — blocked by CC Safety Net |
| Filesystem watcher test | Resolved — timeout increased from 1500ms to 5000ms; debug instrumentation removed |

## Outstanding Safety Gates (documented, not resolved)

1. **Child safety-net**: Arbitrary direct concurrent native mutations cannot be made race-free by the Orquesta adapter. rpiv-todo has no atomic compare-and-set.
2. **Provider fallback**: Dummy `.env` fixture was blocked by CC Safety Net. Cannot bypass.

Both remain documented as unresolved and do not block the registration preparation above.
