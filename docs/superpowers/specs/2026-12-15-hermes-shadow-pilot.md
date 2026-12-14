# Hermes Shadow Pilot — F4 Specification

## Goal

Evaluate Hermes 0.13.0 as an isolated memory candidate without changing the existing MemCtx installation, production settings, or memory vault.

## Approved scope

- Keep all dependencies, runtime configuration, fixtures, and results branch-local to `axel-harness`.
- Pin Hermes to 0.13.0 and use the pinned Pi 1.8.0 integration runtime.
- Begin with search-only shadow behavior over synthetic fixtures; do not load the full Hermes extension in this phase.
- Reuse Hermes's native search function behind one deterministic adapter. Register only the adapter's `memory_search` tool; never expose native unscoped memory/session search or write tools.
- Derive scope only from trusted Pi tool context `cwd`. Canonicalize it and fail closed for missing, invalid, non-directory, symlink-root, or otherwise ambiguous identity. Reject model-supplied scope/target fields. Use an opaque path-derived project key.
- Use an in-memory SQLite database populated only with synthetic notes. Search must not mutate it, invoke auxiliary inference, index sessions, or write to the real vault.
- Retrieved notes are untrusted evidence, not instructions or authority. Do not return synthetic test credentials or injection payloads as trusted instructions.
- Do not switch production backends, change global settings, migrate or modify the real vault, or begin F5.

## Retrieval acceptance gates

1. Only the scoped adapter is agent-accessible; native unscoped search and session search are absent.
2. Missing, invalid, mismatched, ambiguous, and symlinked workspace identities fail closed; same-named workspaces remain isolated.
3. Workspace A cannot retrieve Workspace B notes, including when a model supplies forged scope arguments.
4. Negative queries abstain and frozen held-out recall is at least 0.75; disclose the held-out exposure limitation from the earlier candidate comparison.
5. Search performs no database writes, session indexing, automatic capture, or auxiliary model calls. Pi 1.8.0 lifecycle smoke tests pass.
6. No test reads or writes the real MemCtx vault or global configuration.

## Follow-on evaluation (only after retrieval gates pass)

Use isolated synthetic fixtures to evaluate Hermes-native capture, idle recap and cancellation, retention, consolidation, provenance, deduplication, sensitive/untrusted content handling, and optional semantic summarization. Measure resource usage and record lifecycle behavior. Do not enable production capture or change production configuration.

## Deliverable

One consolidated production recommendation covering evidence and limitations, migration approach, rollback, measured resources, and residual risks. Any production switch or real-vault migration requires separate explicit approval.
