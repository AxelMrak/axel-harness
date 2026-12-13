# axel-harness

A small Pi harness prototype. F2's offline skill catalog/router and the Orquesta core are implemented. F3 is not production-ready: child safety and provider fallback remain unverified, the normal extension does not start catalog watching or register the child hook, and a live bounded model evaluation remains outstanding.

## Baseline

- `src/skills/` discovers skill metadata, recommends candidates, and resolves paths. F2 never loads skill bodies or activates skills by itself.
- `src/orquesta/` contains the deterministic workflow core and opt-in Pi adapters. Root-turn skill activation adds only one authorized canonical-library skill's metadata to a user run's structured prompt options; Pi's native reader loads the body on demand. It does not change global settings, skill flags, or symlinks.
- `src/orquesta/authorization.ts` — `SkillAuthorizationManifest`, `evaluateAuthorization()` (default-deny, exact identity match, scope gating, expiration check), `validateManifest()`, `createAuthorizationEntry()`, `upsertEntry()`, `removeEntry()`, `getAuthorizedSkillsForScope()`, `reconcileManifest()`.
- `src/orquesta/pi-registration.ts` — `registerOrquestaPiExtensions()` wiring root-turn and child-subagent adapters as Pi extensions; opt-in, reversible, no `~/.pi/settings.json` changes.
- Operator-owned manifest at `~/.pi/agent/orquesta-authorization.json` with 14 approved entries; extension entrypoint at `~/.pi/agent/extensions/orquesta.ts` auto-discovered by Pi's standard loader.
- Tests use temporary synthetic catalogs. CI does not require a Pi installation, a local skill library, private settings, or credentials.
- F2's frozen synthetic evaluation (2026-12-12): development, 28 cases — Recall@5 92.9%, top-1 95.5%, outcome accuracy 100%; held-out, 12 cases — Recall@5 90%, top-1 80%, outcome accuracy 91.7%, non-recommendation accuracy 100%. The held-out split is historical evidence and must not be used for tuning.
- Local router query latency was P50/P95 1.08/2.26 ms. The comparison baseline using the external `search.sh` was 3.08/6.39 s; these environment-specific measurements are not performance guarantees.

## Verify

Requires Node.js 26.x and Bun 1.3.14. CI runs `bun install --frozen-lockfile`, `bun run test:unit`, `npm ci`, `npm run typecheck`, and `npm run test:pi18`. The catalog watcher test exposed a macOS startup race: `fs.watch()` returns before its event backend is ready, so an immediate file edit can be missed. `watch()` now schedules one catch-up reconciliation after watcher setup; assertions and timeouts were not weakened.

The Pi 1.8.0 lifecycle profile uses temporary synthetic skills and the installed `ExtensionRunner`/prompt builder. It does not load user settings or call a model provider. Set `PI_CODING_AGENT_PACKAGE` to the installed Pi 1.8.0 package root before running:

```sh
PI_CODING_AGENT_PACKAGE=/path/to/pi-1.8.0/node_modules/@earendil-works/pi-coding-agent npm run test:pi18
```

The root-turn adapter requires a host-provided F2 router configured with trusted scopes and explicit exclusions. The installed extension currently omits `catalog.watch()` and does not pass `resolveAgentPolicy`, so live catalog watching and child-subagent activation are not registered in the normal runtime. The child safety gate remains blocked by rpiv-todo's lack of atomic compare-and-set; provider-fallback verification remains blocked pending a supported isolated test harness. A live model-backed evaluation is also outstanding; do not use the blocked GPT-6.2 Sol fallback. No global loadout changes or F4 work are included.

## Optional F2 comparison evaluation

This comparison needs a skill library and the existing `search.sh`; neither is bundled. Set `PI_HARNESS_SKILL_LIBRARY` and `PI_HARNESS_SEARCH_SCRIPT`, then run `npm run evaluate -- --split development`. The held-out split additionally requires `--ranking-frozen` after ranking is frozen.

No skill-library bodies, personal Pi configuration, session data, credentials, or private audit reports are included.
