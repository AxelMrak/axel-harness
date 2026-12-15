# axel-harness

A small Pi harness prototype. F2's offline skill catalog/router and the Orquesta core are implemented. F3 production wiring is now locally verified: the installed extension starts/stops catalog watching, registers the state/evidence adapters, requires CC Safety Net for child launches, and supplies an effective child-policy resolver. Clean-checkout verification passed; the final remediation is merged through dev to main, hosted CI and security checks passed, and the production loader is pinned to commit b0adb4a0f501dd3044f8cc52ca2382e257c04113.

## Baseline

- `src/skills/` discovers skill metadata, recommends candidates, and resolves paths. F2 never loads skill bodies or activates skills by itself.
- `src/orquesta/` contains the deterministic workflow core and opt-in Pi adapters. Root-turn skill activation adds only one authorized canonical-library skill's metadata to a user run's structured prompt options; Pi's native reader loads the body on demand. During a continuous run, the existing Orquesta tool also accepts `action: "discover-skills"` with a concise `query` and an optional `taskId` for task context, returning at most three exact-authorized skill references per call (five per task), only when Pi's native `read` tool is callable; the Lead may then read the returned path. Discovery returns no bodies, abstains on weak/unauthorized/duplicate requests, tracks successful reads, excludes explicit `disable-model-invocation` skills, and is never called automatically at phase transitions. It leaves Pi's system prompt and `/skill:name` catalog untouched.
- `src/orquesta/authorization.ts` — `SkillAuthorizationManifest`, `evaluateAuthorization()` (default-deny, exact identity match, scope gating, expiration check), `validateManifest()`, `createAuthorizationEntry()`, `upsertEntry()`, `removeEntry()`, `getAuthorizedSkillsForScope()`, `reconcileManifest()`.
- `src/orquesta/pi-registration.ts` — `registerOrquestaPiExtensions()` wiring root-turn and child-subagent adapters as Pi extensions; opt-in, reversible, no `~/.pi/settings.json` changes.
- Operator-owned manifest at `~/.pi/agent/orquesta-authorization.json` with 14 approved entries; extension entrypoint at `~/.pi/agent/extensions/orquesta.ts` auto-discovered by Pi's standard loader.
- Tests use temporary synthetic catalogs. CI does not require a Pi installation, a local skill library, private settings, or credentials. The Pi 1.8.0 synthetic-provider lifecycle test verifies discovery followed by a native skill-file read within one continuous agent run.
- F2's frozen synthetic evaluation (2026-12-12): development, 28 cases — Recall@5 92.9%, top-1 95.5%, outcome accuracy 100%; held-out, 12 cases — Recall@5 90%, top-1 80%, outcome accuracy 91.7%, non-recommendation accuracy 100%. The held-out split is historical evidence and must not be used for tuning.
- Local router query latency was P50/P95 1.08/2.26 ms. The comparison baseline using the external `search.sh` was 3.08/6.39 s; these environment-specific measurements are not performance guarantees.

## Verify

Requires Node.js 26.x and Bun 1.3.14. The repository workflow preserves the Bun/Node hybrid, installs the pinned Pi 1.8.0 and `pi-model-fallback` test runtime from `ci/pi-runtime/package-lock.json`, resolves package roots dynamically, then runs `npm ci`, typecheck, mandatory Pi lifecycle tests, and the synthetic provider-fallback test. No credentials or live inference are needed in CI. For local Pi integration commands, set `PI_CODING_AGENT_PACKAGE` to an installed Pi 1.8.0 package root. The catalog watcher test exposed a macOS startup race: `fs.watch()` returns before its event backend is ready, so an immediate file edit can be missed. `watch()` now schedules one catch-up reconciliation after watcher setup; assertions and timeouts were not weakened.

The Pi 1.8.0 lifecycle profile uses temporary synthetic skills and the installed `ExtensionRunner`/prompt builder. Its on-demand discovery integration uses a synthetic provider to verify discover → native `read` → response within one continuous agent run; it makes no external provider request or auxiliary model call. It does not load user settings. Set `PI_CODING_AGENT_PACKAGE` to the installed Pi 1.8.0 package root before running:

```sh
PI_CODING_AGENT_PACKAGE=/path/to/pi-1.8.0/node_modules/@earendil-works/pi-coding-agent npm run test:pi18
```

The installed extension uses the host-provided trusted-scope router; it starts `catalog.watch()` on `session_start`, closes catalog/router/observer resources on shutdown, registers the Orquesta state tool and host-observed evidence hooks, and resolves child policies against Pi's effective launch contract. Child skill injection requires a fresh, skill-isolated child, canonical path resolution, native `read` permission, and a session-scoped required CC Safety Net extension. A controlled read-only reviewer child exercised that path. The synthetic provider fallback test uses Pi's SDK, temporary settings and synthetic providers only; it makes no external provider request and creates no `.env` fixture. A four-case bounded model evaluation passed on authenticated `openai-codex/gpt-6-luna`; the blocked GPT-6.2 Sol route was not invoked. rpiv-todo still lacks atomic compare-and-set, so concurrent direct native-todo mutations remain a documented follow-up risk, accepted as non-blocking for F3. No global loadout changes or F4 work are included.

To reproduce the Pi integration checks from a clean checkout, install the lockfile-pinned runtime and resolve its paths dynamically:

```sh
npm ci --prefix ci/pi-runtime --ignore-scripts --no-audit --no-fund
PI_NODE_MODULES="$(npm root --prefix ci/pi-runtime)"
export PI_CODING_AGENT_PACKAGE="$PI_NODE_MODULES/@earendil-works/pi-coding-agent"
export PI_MODEL_FALLBACK_PACKAGE="$PI_NODE_MODULES/pi-model-fallback"
npm run test:pi18
npm run test:provider-fallback
```

Both tests use offline synthetic fixtures; the provider-fallback test writes only under a temporary directory and uses no production credentials.

## Optional F2 comparison evaluation

This comparison needs a skill library and the existing `search.sh`; neither is bundled. Set `PI_HARNESS_SKILL_LIBRARY` and `PI_HARNESS_SEARCH_SCRIPT`, then run `npm run evaluate -- --split development`. The held-out split additionally requires `--ranking-frozen` after ranking is frozen.

No skill-library bodies, personal Pi configuration, session data, credentials, or private audit reports are included.
