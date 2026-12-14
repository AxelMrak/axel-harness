# F6 deterministic architecture pilot

**Approved scope:** adopt the pinned AEL 0.2.0 CLI and repository CI check only. Do not install a Pi extension, add static prompt instructions, or change runtime settings. Start from the F5 publication (`8cd37c2`, PR #9); keep native Pi 1.8.0 compaction, MemCtx disabled, Hermes experimental, and PR #7 out of this branch.

## Scope and workflow

AEL 0.2.0 owns the F2 skills, pure Orquesta state/policy, skill authorization, Pi adapters, and CLI composition files. F2 discovers metadata without authority; the approved [Orquesta design](superpowers/specs/2026-12-13-orquesta-core-design.md) makes core state and policy independent of skill discovery and Pi. Thus retrieval cannot import authorization or orchestration, core cannot import discovery or Pi, and authorization cannot depend on the host adapter that calls it. Adapters are the place to combine these dependencies, not a second permission layer. The KCL spec does not repeat TypeScript types or model every symbol.

The [AEL v0.2.0 release](https://github.com/0xff-ai/ael/releases/tag/v0.2.0) is pinned in CI by version and Linux archive SHA-256. For local use, download that release's archive for your platform and `SHA256SUMS`, verify the archive, and extract only `ael` under ignored `reports/f6/ael/`. The pilot used the published macOS archive, verified its checksum and `ael --version`, and consulted the installed `ael doc overview workflow languages Component impl.Bind Invariant Decision kcl.mod arch/forbidden-dep`. For setup, `ael setup` would install discovered harness skills by default; this pilot used only `ael init --no-daemon`, with no skill or hook installation. The upstream [examples repository](https://github.com/0xff-ai/ael-examples/tree/main/preact) supplied the inspectable Preact example; [Workbench](https://ael.sh/w/preact) was not needed.

To reproduce the local install from the repository root (requires `gh`, `shasum`, and `tar`):

```sh
set -eu
case "$(uname -s)" in
  Darwin) platform=apple-darwin ;;
  Linux) platform=unknown-linux-gnu ;;
  *) echo 'Unsupported OS' >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64|aarch64) arch=aarch64 ;;
  x86_64) arch=x86_64 ;;
  *) echo 'Unsupported architecture' >&2; exit 1 ;;
esac
archive="ael-$arch-$platform.tar.gz"
mkdir -p reports/f6
install_dir=$(mktemp -d "$PWD/reports/f6/ael.XXXXXX")
gh release download v0.2.0 -R 0xff-ai/ael -p "$archive" -p SHA256SUMS -D "$install_dir"
(
  cd "$install_dir"
  expected=$(awk -v asset="./$archive" '$2 == asset {print $1}' SHA256SUMS)
  actual=$(shasum -a 256 "$archive" | awk '{print $1}')
  test -n "$expected" && test "$actual" = "$expected" || exit 1
  tar -xzf "$archive" ael
  test "$(./ael --version)" = 'ael 0.2.0'
)
export PATH="$install_dir:$PATH"
```

Before a relevant edit, run `ael contract --no-daemon src/orquesta/state.ts` (substitute the actual file). After edits run `ael check --strict --no-daemon` and the tests appropriate to the change. Do not fetch contracts or rerun the whole repository after every trivial edit. For an active Orquesta task, record an actual observed successful check at the current revision as evidence; the observation alone does not satisfy a criterion. `ael lock --no-daemon` updates integrity baselines only for explicitly authorized contract revisions, not to resolve ordinary implementation failures.

## Evidence

Each negative ran independently in a disposable Git repository: strict compliant check first, apply one mutation, check the specific diagnostic and exit code, restore the original bytes, then rerun strict successfully. No runtime source or existing verifier was modified in the real worktree.

| Mutation | Expected and observed |
|---|---|
| Import authorization from `src/skills/router.ts` | `arch/forbidden-dep`, exit 1 |
| Import `pi-adapter.ts` from core `state.ts` | `arch/forbidden-dep`, exit 1 |
| Import `pi-adapter.ts` from `authorization.ts` | `arch/forbidden-dep`, exit 1 |
| Add optional parameter to `evaluateAcceptance` | `drift/signature-changed`, exit 1 |
| Append a comment to the bound core test file | `drift/verifier-modified`, exit 1 |
| Remove skills → authorization prohibition without acceptance | `model/readonly-spec`, exit 3 |
| Compare the same weakened specification with `diff --fail-on-breaking` | Breaking `component.skills.forbids` change, exit 1 |

Strict check: eight entities, 101/101 public symbols in the indexed scope covered by ownership or anchors, and six resolved verifier files. On the local macOS disposable fixture, median wall time over five invocations was **54 ms** for strict check and **39 ms** for scoped contract retrieval; the latter printed **1,155 bytes**. The KCL spec is **3,349 bytes**, manifest **191 bytes**, and lock **1,394 bytes**. These are local process measurements, not model tokens or hosted-runner timings. CLI use incurs one explicit subprocess per invocation; no daemon, lifecycle subprocess, or auxiliary model call is introduced by the proposed integration.

Local regression checks passed: 97 unit tests, three real Pi lifecycle/discovery tests, one synthetic provider-fallback test, and TypeScript typecheck. The optional F2 development ranking comparison did not complete: its external `search.sh` requires `HOME`, which the comparison subprocess does not provide. This is an evaluation limitation, not an observed F6 regression: no ranking or evaluator code changed in this pilot.

## Existing instructions and enforcement

| Constraint | Enforcement and verifier coverage |
|---|---|
| Manual-only, excluded, untrusted, or quarantined skills cannot be automatically activated | Catalog exclusions, live identity/scope validation and adapter checks. Bound root adapter, authorization and child override tests cover activation; `catalog.test.ts` separately covers quarantined roots. |
| Discovery does not confer execution authority | Metadata-only discovery and native tool dispatch; bound genuine Pi discovery run plus `orquesta-skill-discovery.test.ts`. Scope authorization is not a tool grant. |
| No verified completion without current, matching evidence | Core acceptance and adapter validation; both test files bound. They test stale or mismatched evidence, native completion without evidence, and host-observed provenance. |
| Escalation is not authorization | Core separates intent, kind and track; bound core tests cover intent preservation. Only explicit host/user authorization can grant execution. |
| Native safety remains authoritative | Orquesta preserves native dispatch and does not launch or mint permissions; child override tests cover its limited observer role. AEL cannot prove CC Safety Net or direct native calls cannot be bypassed. |
| Layer directions and locked anchors | AEL and disposable negative controls above. TypeScript typecheck and current TypeScript behavioral tests did not enforce these specific import directions; no existing dedicated import graph test was found. AEL adds scoped discovery and lock review, not another behavioral test runner. |
| Detailed procedures and judgment | Discover procedures through F3.1 as needed; retain persistent human instructions on authority, scope, waivers and review. No instructions removed before F7 validation. |

## Trust and deployment boundary

CI uses the pull request target's merge base, fails if it cannot resolve that base, checks with `--strict --yes`, and reports AEL diffs with `--fail-on-breaking` after bootstrap. `--yes` lets CI evaluate a proposed spec; it does not authorize it. The first PR has no AEL baseline, so the complete spec and verifier bindings need human review. Review later changes to `.ael/`, bound verifier files, and `.github/` as contract changes, including re-locks and waivers; AEL's diff treats some changes as review-required, not breaking. Obtain explicit operator approval before weakening a contract, granting a waiver, or re-locking a bound verifier. A passing CI check is not that approval. Consider required checks and code-owner review for those paths in a separate approval; no remote branch protection was changed. PR-controlled CI can itself be changed, so review of the workflow is essential.

Local acceptance or shell access can bypass local checks. AEL checks supported imports and locked signatures, not arbitrary runtime dependency injection or a signature-preserving implementation change. Verifier bindings resolve and hash files; **they neither run tests nor prove prose**. Existing CI runs the tests independently. Native task and subagent controls are unchanged.

`@0xff-ai/pi-ael` was not publicly resolvable from npm (including the exact `0.2.0` lookup) or a same-named upstream repository. The pinned AEL CLI lists Claude Code and Git hook integration, not Pi. No official Pi package was available to load, so file-scoped contract delivery, lifecycle hooks, feedback versus blocking, check frequency, or coexistence with CC Safety Net and F3.1 could not be tested for that extension. No mock or wrapper substitutes for this. The real Pi 1.8.0 suites verify the unchanged native runtime, not a missing plugin.
