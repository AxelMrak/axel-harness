# F5 context evaluation

**Decision: retain native Pi 1.8.0 with no production changes.** The strongest tested pruning alternative reduced request size but dropped active verification evidence. This is a bounded research result, not a rollout or a claim that F5's production improvement gate passed. The baseline is F3.1 `main` (`b110d447248f7af0e8629ad356573d56ed9112b8`, [PR #6](https://github.com/AxelMrak/axel-harness/pull/6)); [PR #7](https://github.com/AxelMrak/axel-harness/pull/7) is rejected and excluded. MemCtx remained disabled; no vault reads/writes were needed for F5.

## Source and compatibility screen

All three packages were available from npm; the release tarballs were inspected without running install scripts. Their source repositories were not archived, with pushes on December 11, 14, and 1, 2026 respectively. This is a maintenance snapshot, not a support guarantee. Each pinned package loaded in a separate Pi 1.8.0 SDK session and completed one offline prompt with a single request and no tool calls. That proves basic API compatibility only, not behavior under pressure.

| Candidate | What the inspected implementation does | Limit |
|---|---|---|
| [pi-condense 2.19.0](https://github.com/jjuraszek/pi-condense) | `index.ts` registers `context`, `agent_settled`, and compaction/tree hooks; projects archived tool results and batches semantic work after settled runs. | Off by default is not a strict no-op: `context` also caps images where provider limits apply, and a marker guard can block a tool call. No UI means its post-settle flush is skipped. Too many behaviors to adopt for a deterministic pruning-only policy. |
| [pi-context-prune 3.3.0](https://github.com/championswimmer/pi-context-prune) | `dist/index.js`, `dist/src/pruner.js`, and `dist/src/summarizer.js` implement batch summaries, projected tool-call/result removal, and archival query. | Savings depend on semantic summaries; enabled modes can add inference. A one-turn smoke doesn't prove active evidence preservation or cache economics. |
| [pi-compactor 0.2.1](https://github.com/jals1212/pi-compactor) | `src/cycle.ts` appends native boundary `context_edit` drafts; `src/pruning.ts` prioritizes superseded reads, then large old results. Can run handoff/preflight and a separate summary. | Recent-turn protection is not task-relevance protection. The planner has no Orquesta evidence or active-skill exemption. This was the best candidate for testing deterministic pruning and it failed the active evidence gate below. |

The installed Pi 1.8.0 `dist/core/compaction/compaction.js` uses the model context window minus a 16,384-token reserve and a 20,000-token recent-history target by default; overflow recovery is a separate path. `agent-session.js` drives `session_before_compact` and native summaries; `session-manager.js` reconstructs request context without deleting the original session entries. The public `context` hook can project a request without persistence; `turn_end` and `agent_before_settle` can return native `context_edit` drafts. Drafts persist projections, so disabling an extension is **not** proof existing edits disappear. `context_with_system` is not needed to replace the system prompt. Keep current prompts and authorization intact.

[Oh My Pi pruning source](https://github.com/can1357/oh-my-pi/blob/main/packages/agent/src/compaction/pruning.ts) protects skill reads, has cache-lookback/tail gating and supersession logic, and supports in-place mutation with undo on persistence failure. Its documented async and mid-turn compaction belong to a different runtime; neither its scheduler nor its history mutation should be imported. [OpenAI prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) favors a stable prefix; [OpenAI Responses compaction](https://developers.openai.com/api/docs/guides/compaction) is provider-specific, not interchangeable with Pi summaries. [Anthropic context engineering](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) treats summaries as lossy and recommends retaining decisions and unresolved work. These are design inputs, not evidence of savings on the configured provider.

## Workspace audit

One recorded session was available under the exact repository workspace. No explicit Orquesta track event was present, so this is **not** a representative historical FAST/STANDARD/DEEP sample. No raw session text was exported.

- Recorded system sections: 6,915 characters project context (global `AGENTS.md`: 6,741 bytes), 2,882 ponytail guidance, 1,412 advertised subagents, 1,332 Pi docs guidance, 333 other system text. No separately recorded advertised skill metadata or loaded skill body in this session. Hosted tool schemas, separators, and serialization can add request overhead.
- Transcript contributions: 554 characters user, 1,921 assistant text, 430 subagent tool result, and 2,779 serialized characters in a subagent notification. No ordinary read/tool result, rendered Orquesta task state, or compaction summary observed. Native persisted task metadata is not itself input until rendered or a tool exposes it.
- Three recorded assistant usage records: 8,962 `input`, 3,584 `cacheRead`, 0 `cacheWrite`, 605 output tokens; Pi-reported total cost 0.00123454. This is provider-adapter telemetry, not a verified invoice. Summed input across requests is not peak context occupancy. Text lengths and per-request estimates are not billing tokens, and cannot be decomposed from aggregate provider usage alone.

**Instruction inventory:** Enforce evidence acceptance, authorization, and tool integrity with code/tests; keep boundary summaries persistent. Recover detailed framework, workflow, and skill procedures via F3.1. Keep trusted authority, active task criteria, constraints, and recovery rules persistent. Investigate duplicate workflow prose across the global rules and ponytail guidance and duplicate subagent completion delivery first. These are candidates, not verified removals. No blinded ablation was performed and no consequential guidance was removed.

## Bounded offline comparison

[`scripts/f5-context-probe.mjs`](../scripts/f5-context-probe.mjs) runs a real SDK session with a scripted provider, real `read` tool, and disk-backed session. Same 48,000-token synthetic model and prompts in both comparison arms; the candidate had a deliberately low 25% soft threshold to exercise pruning quickly, 90% hard threshold, one protected recent turn, 500-token result minimum, and no preflight. These are **not** recommended settings. Input estimate is `ceil(serialized provider context characters / 4)`; output is similarly estimated. No provider cache was exercised and no billable inference ran. Timing is local harness overhead, not production latency.

| Arm | Requests | Peak estimated input | Total estimated input / output | Compactions / context edits | Debugging gate visible / stale log visible | Local time |
|---|---:|---:|---:|---:|---|---:|
| Native | 7 | 13,205 | 60,812 / 143 | 0 / 0 | yes / yes | 18 ms |
| pi-compactor | 7 | 10,075 | 34,214 / 145 | 0 / 1 | **no** / yes | 22 ms |
| Native manual recovery (additional arm) | 10 | 13,211 | 63,926 / 206 | 1 / 0 | preserved after reopening via scripted summary | 23 ms |

The candidate saved 24% peak and 44% cumulative estimated input, but pruned the unresolved verification result before the irrelevant log. There were no unpaired tool results, raw evidence remained recoverable in all arms, and the probe did not issue repeated reads. It did not measure whether a real agent would reread or accidentally accept work. The FAST-like first prompt took one request and no auxiliary calls. An unrelated task switch did not clear the previous stale log in either arm. The native recovery arm used 1,841 estimated summary-request input tokens and 50 output tokens over two scripted summary requests, then closed and reopened the persisted session. This proves native persistence/replay with a supplied summary, not semantic summary accuracy. The probe does not model a full multi-phase implementation or real-model correctness, or establish hard guarantees for Orquesta state across compaction. F3.1 discovery and authorization regression coverage comes from the baseline suites, not the scripted probe.

FAST 24k / STANDARD 64k / DEEP 128k remain experimental soft observation points, not production thresholds. On the test model, 64k and 128k exceed the window; on a 131,072-token model, 128k is above Pi's default reserve boundary. Work remaining, active evidence, measured stale payload, and the cache prefix at risk matter more than a track or phase transition. Neither a threshold crossing nor a task transition should independently trigger pruning. No mandatory FAST auxiliary inference is proposed. Safe policy for unrelated work today is to start a fresh native session and leave the old one intact for recovery; do not carry forward the entire transcript.

## Reproduce and disposition

Run from the repository root with Node 26 and an ignored, fresh sandbox. No production agent directory or package registration is used:

```sh
set -eu
mkdir -p reports
root=$(mktemp -d "$PWD/reports/f5-probe.XXXXXX")
npm install --prefix "$root" --ignore-scripts --no-audit --no-fund --save-exact \
  @earendil-works/pi-coding-agent@1.8.0 pi-compactor@0.2.1
for arm in native pi-compactor native-recovery; do
  profile="$root/compare/$arm"
  mkdir -p "$profile/home"
  F5_PROBE_ROOT="$root" HOME="$profile/home" XDG_CONFIG_HOME="$profile/home/.config" \
    PI_CODING_AGENT_DIR="$profile/agent" node scripts/f5-context-probe.mjs "$arm"
done
```

Baseline on the clean F3.1 worktree: 97 Bun unit tests, 3 Pi lifecycle/discovery tests, and 1 isolated provider-fallback test passed; `tsc --noEmit` passed. No production settings, AGENTS instructions, CI workflow, or dependencies change in this proposal. Rollback is simply to stop using the sandbox; no production rollback or session rewriting is required. Do not deploy the tested candidate settings, enable MemCtx, or start F6. **F5 is concluded as research only. The production improvement gate was not met:** `pi-compactor` removed unresolved verification evidence from active context. The offline estimates are not measured production token savings or evidence of successful adaptive context management. Defer representative model-backed comparisons (including cache, cost, latency, and correctness) and blinded instruction ablations to F7.
