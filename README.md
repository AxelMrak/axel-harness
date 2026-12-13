# axel-harness

A small Pi harness prototype. The published baseline contains F2's offline skill catalog and router; F3 is not implemented yet.

## Baseline

- `src/skills/` discovers skill metadata, recommends candidates, and resolves paths. F2 never loads skill bodies or activates skills.
- Tests use temporary synthetic catalogs. CI does not require a Pi installation, a local skill library, private settings, or credentials.
- F2's frozen synthetic evaluation (2026-12-12): development, 28 cases — Recall@5 92.9%, top-1 95.5%, outcome accuracy 100%; held-out, 12 cases — Recall@5 90%, top-1 80%, outcome accuracy 91.7%, non-recommendation accuracy 100%. The held-out split is historical evidence and must not be used for tuning.
- Local router query latency was P50/P95 1.08/2.26 ms. The comparison baseline using the external `search.sh` was 3.08/6.39 s; these environment-specific measurements are not performance guarantees.

## Verify

Requires Node.js 26.x. Run `npm ci`, `npm test`, and `npm run typecheck`.

## Optional F2 comparison evaluation

This comparison needs a skill library and the existing `search.sh`; neither is bundled. Set `PI_HARNESS_SKILL_LIBRARY` and `PI_HARNESS_SEARCH_SCRIPT`, then run `npm run evaluate -- --split development`. The held-out split additionally requires `--ranking-frozen` after ranking is frozen.

No skill-library bodies, personal Pi configuration, session data, credentials, or private audit reports are included.
