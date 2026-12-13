# Orquesta Authorization Inventory

## Scope

Complete inventory of all 43 model-invocable canonical-library skill candidates eligible for root-turn and child-subagent activation under the Orquesta authorization manifest. Each candidate has been verified against `~/.agents/library` frontmatter and resolved canonical paths.

## Definitions

- **Globally advertised** — skill is symlinked in `~/.agents/skills` and always-on in every task's prompt. Already authorized by virtue of being globally advertised; no manifest entry needed.
- **Excluded** — skill is excluded in `~/.pi/agent/settings.json` `"skills"` array with `!` prefix. Not discoverable, not eligible for activation.
- **Model-invocable** — not excluded, `disable-model-invocation` is not `true`, `nativeInvocation` is `enabled` or `not-discovered`.
- **Manual-only native** — `nativeInvocation: "manual-only"` means Pi does not load it on demand for model-invocation. These are NOT eligible for Orquesta activation.

## Groups

### Group A — Planning & Process (root-turn recommended)

These skills support root-turn planning, workflow scaffolding, and documentation. Recommended for root-turn scope since they guide how work is structured before any implementation begins.

| # | Skill ID | Canonical Path | Purpose | Recommended Scope | Authorize? | Risk |
|---|----------|---------------|---------|-------------------|------------|------|
| A1 | `canonical-library:anthropos/SKILL.md` | `/Users/axelmrak/.agents/library/anthropos/SKILL.md` | Axel's behavioral rules — communication style, decision-making, anti-patterns. Applies on every task. | root-turn | **Yes** | Low — behavioral guardrail, no code generation |
| A2 | `canonical-library:axel-planning/SKILL.md` | `/Users/axelmrak/.agents/library/axel-planning/SKILL.md` | Implementation planning — roadmaps, migration plans, architecture proposals, refactor evaluation. | root-turn | **Yes** | Low — planning only, no direct code changes |
| A3 | `canonical-library:axel-workflow/SKILL.md` | `/Users/axelmrak/.agents/library/axel-workflow/SKILL.md` | Project scaffolding — repo structure, GitHub Actions, CI/CD, pipeline review, branch protection, docker-compose. | root-turn | **Yes** | Medium — creates CI/CD files and branch config |
| A4 | `canonical-library:cognitive-doc-design/SKILL.md` | `/Users/axelmrak/.agents/library/cognitive-doc-design/SKILL.md` | Documentation design — READMEs, RFCs, onboarding guides, architecture docs that reduce cognitive load. | root-turn | **Yes** | Low — documentation only |
| A5 | `canonical-library:skill-improver/SKILL.md` | `/Users/axelmrak/.agents/library/skill-improver/SKILL.md` | Skill quality auditing — audit and upgrade existing LLM-first skills. | root-turn | **Yes** | Low — reads/writes SKILL.md files only |

### Group B — Collaboration & Delivery (root-turn + child-subagent)

These skills support PR standards, branching, commits, debugging, testing, and verification — used both at root-turn and by child subagents.

| # | Skill ID | Canonical Path | Purpose | Recommended Scope | Authorize? | Risk |
|---|----------|---------------|---------|-------------------|------------|------|
| B1 | `canonical-library:axel-pr-standards/SKILL.md` | `/Users/axelmrak/.agents/library/axel-pr-standards/SKILL.md` | PR branching and creation standards from dev — branch from dev, chained PRs. | root-turn + child-subagent | **Yes** | Low — advisory standards only |
| B2 | `canonical-library:branch-pr/SKILL.md` | `/Users/axelmrak/.agents/library/branch-pr/SKILL.md` | Gentle AI pull requests with issue-first checks — creating, opening, preparing PRs. | root-turn + child-subagent | **Yes** | Low — advisory + PR creation guidance |
| B3 | `canonical-library:work-unit-commits/SKILL.md` | `/Users/axelmrak/.agents/library/work-unit-commits/SKILL.md` | Plan commits as reviewable work units — commit splitting, chained PRs, tests+docs with code. | root-turn + child-subagent | **Yes** | Low — commit planning only |
| B4 | `canonical-library:systematic-debugging/SKILL.md` | `/Users/axelmrak/.agents/library/systematic-debugging/SKILL.md` | Bug, test failure, unexpected behavior investigation — systematic debugging before fixes. | root-turn + child-subagent | **Yes** | Low — diagnostic only |
| B5 | `canonical-library:testing-strategy/SKILL.md` | `/Users/axelmrak/.agents/library/testing-strategy/SKILL.md` | Test strategy design — coverage plan, test architecture, TDD. | root-turn + child-subagent | **Yes** | Low — strategy only |
| B6 | `canonical-library:verification-before-completion/SKILL.md` | `/Users/axelmrak/.agents/library/verification-before-completion/SKILL.md` | Completion verification — confirm work is complete, fixed, or passing before claiming done. | root-turn + child-subagent | **Yes** | Low — verification only |

### Group C — Implementation Support (child-subagent recommended)

These skills support concrete implementation work delegated to child subagents. Recommended for child-subagent scope since they're typically invoked during agent work rather than root-turn planning.

| # | Skill ID | Canonical Path | Purpose | Recommended Scope | Authorize? | Risk |
|---|----------|---------------|---------|-------------------|------------|------|
| C1 | `canonical-library:database-schema-design/SKILL.md` | `/Users/axelmrak/.agents/library/database-schema-design/SKILL.md` | Database schema design — SQL/NoSQL schemas, relationships, indexing, migrations. | child-subagent | **Yes** | Medium — schema changes affect data |
| C2 | `canonical-library:security-best-practices/SKILL.md` | `/Users/axelmrak/.agents/library/security-best-practices/SKILL.md` | Security best practices — HTTPS, CORS, XSS, SQL Injection, CSRF, rate limiting, OWASP Top 10. | child-subagent | **Yes** | Medium — security guidance, no direct changes |
| C3 | `canonical-library:typescript-expert/SKILL.md` | `/Users/axelmrak/.agents/library/typescript-expert/SKILL.md` | TypeScript/JavaScript expertise — type-level programming, monorepo management, migration strategies. | child-subagent | **Yes** | Low — language guidance only |

### Group D — Excluded from initial loadout

The remaining 31 eligible candidates are intentionally excluded from the initial production loadout. They remain discoverable and recommendable by the router but are NOT authorized for model-invocable activation until a concrete always-on need and operator approval exist.

These include: `12-principles-of-animation`, `architecture`, `baseline-ui`, `brandkit`, `chained-pr`, `comment-writer`, `create-auth-skill`, `design-taste-frontend-v1`, `drizzle`, `frontend-slides`, `full-output-enforcement`, `geo-content-optimizer`, `go-testing`, `gpt-taste`, `high-end-visual-design`, `image-to-code`, `imagegen-frontend-mobile`, `imagegen-frontend-web`, `industrial-brutalist-ui`, `issue-creation`, `judgment-day`, `minimalist-ui`, `nvim-context`, `nvim-control`, `nvim-read`, `pwa-expert`, `rdd-defect-workflow`, `redesign-existing-projects`, `stitch-design-taste`, `systemic-issue-triage`, `webapp-testing`.

**Risk note**: Skills like `create-auth-skill`, `full-output-enforcement`, `image-to-code`, `gpt-taste`, `high-end-visual-design` produce code or design output that could introduce vulnerabilities or bloat without careful review. Exclude until specific need arises.

### Globally Advertised (always-on, no manifest entry needed)

| Skill | Path | Note |
|-------|------|------|
| `axel-git-standards` | `~/.agents/library/axel-git-standards/SKILL.md` | Symlinked in `~/.agents/skills` |
| `brainstorming` | `~/.agents/library/brainstorming/SKILL.md` | Symlinked in `~/.agents/skills` |
| `clean-code-principles` | `~/.agents/library/clean-code-principles/SKILL.md` | Symlinked in `~/.agents/skills` |
| `orquesta` | `~/.agents/library/orquesta/SKILL.md` | Symlinked in `~/.agents/skills` |
| `skill-library` | `~/.agents/library/skill-library/SKILL.md` | Symlinked in `~/.agents/skills` |
| `solid-principles` | `~/.agents/library/solid-principles/SKILL.md` | Symlinked in `~/.agents/skills` |
| `systematic-debugging` | `~/.agents/library/systematic-debugging/SKILL.md` | Symlinked in `~/.agents/skills` |
| `testing-strategy` | `~/.agents/library/testing-strategy/SKILL.md` | Symlinked in `~/.agents/skills` |
| `verification-before-completion` | `~/.agents/library/verification-before-completion/SKILL.md` | Symlinked in `~/.agents/skills` |
| `workspace-memory` | `~/.agents/library/workspace-memory/SKILL.md` | Symlinked in `~/.agents/skills` |
| `writing-plans` | `~Users/axelmrak/.agents/library/writing-plans/SKILL.md` | Symlinked in `~/.agents/skills` |

### Excluded by Settings (never eligible)

| Skill | Path | Reason |
|-------|------|--------|
| `astro-framework` | `~/.agents/skills/astro-framework/SKILL.md` | `!` prefix in settings.json |
| `docx` | `~/.agents/skills/docx/SKILL.md` | `!` prefix in settings.json |
| `feature-sliced-design` | `~/.agents/skills/feature-sliced-design/SKILL.md` | `!` prefix in settings.json |
| `google-tagmanager` | `~/.agents/skills/google-tagmanager/SKILL.md` | `!` prefix in settings.json |
| `indexing` | `~/.agents/skills/indexing/SKILL.md` | `!` prefix in settings.json |
| `ios-hig-design` | `~/.agents/skills/ios-hig-design/SKILL.md` | `!` prefix in settings.json |
| `lean-ux` | `~/.agents/skills/lean-ux/SKILL.md` | `!` prefix in settings.json |
| `mercadopago` | `~/.agents/skills/mercadopago/SKILL.md` | `!` prefix in settings.json |
| `neon-postgres` | `~/.agents/skills/neon-postgres/SKILL.md` | `!` prefix in settings.json |
| `steve-jobs-design-review` | `~/.agents/skills/steve-jobs-design-review/SKILL.md` | `!` prefix in settings.json |

## Recommended Initial Production Loadout

**14 skills** across 3 groups:

- **Group A (5)**: anthropos, axel-planning, axel-workflow, cognitive-doc-design, skill-improver — root-turn only
- **Group B (6)**: axel-pr-standards, branch-pr, work-unit-commits, systematic-debugging, testing-strategy, verification-before-completion — root-turn + child-subagent
- **Group C (3)**: database-schema-design, security-best-practices, typescript-expert — child-subagent only

**Batch operator approval is allowed** — all 14 entries can be approved together as a single manifest update. Each skill still has its own exact manifest entry with id, name, canonicalPath, scopes, and description.

## Validation Requirements

Before any manifest entry takes effect, the evaluator validates live resolved skill metadata:
- `source === "canonical-library"`
- `disableModelInvocation === false`
- `nativeInvocation === "enabled"` or `"not-discovered"`
- `invocationRestriction === "none"` or `"manual-only"`
- Exact identity match: `id`, `name`, AND `canonicalPath` all match
- Scope match: entry must include the requested activation scope
- Not expired

Missing or mismatched manifest → default-deny.
