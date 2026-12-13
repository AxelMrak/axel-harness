# axel-harness

A small Pi harness prototype. F2's offline skill catalog/router and the Orquesta core are implemented; F3 production integration is complete and contract-tested against Pi 1.8.0, pending final review of unresolved safety-net and provider-fallback verification.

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

Requires Node.js 26.x. Run `npm ci`, `npm test`, and `npm run typecheck`. `npm test` runs serially because the filesystem-watcher contract test missed events under parallel load; its assertions remain enabled.

The Pi 1.8.0 lifecycle profile uses temporary synthetic skills and the installed `ExtensionRunner`/prompt builder. It does not load user settings or call a model provider. Set `PI_CODING_AGENT_PACKAGE` to the installed Pi 1.8.0 package root before running:

```sh
PI_CODING_AGENT_PACKAGE=/path/to/pi-1.8.0/node_modules/@earendil-works/pi-coding-agent npm run test:pi18
```

The root-turn adapter is opt-in and requires a host-provided F2 router configured with trusted scopes and explicit exclusions. It does not change the global skill loadout; no selective symlink/settings migration is recommended without evidence that a skill must always be present. Remaining F3 gates: child safety-net (rpiv-todo has no atomic compare-and-set) and provider fallback (blocked by CC Safety Net). No F4 work is included.

## Optional F2 comparison evaluation

This comparison needs a skill library and the existing `search.sh`; neither is bundled. Set `PI_HARNESS_SKILL_LIBRARY` and `PI_HARNESS_SEARCH_SCRIPT`, then run `npm run evaluate -- --split development`. The held-out split additionally requires `--ranking-frozen` after ranking is frozen.

No skill-library bodies, personal Pi configuration, session data, credentials, or private audit reports are included.
