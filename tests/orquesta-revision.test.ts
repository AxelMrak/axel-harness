import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { captureRevision, shouldCaptureToolResult } from "../src/orquesta/pi-revision.ts";
import { createTaskState, evaluateAcceptance, recordEvidence } from "../src/orquesta/state.ts";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

test("captureRevision invalidates content changes including unchanged-status untracked files", () => {
  const root = mkdtempSync(join(tmpdir(), "orquesta-revision-"));
  try {
    git(root, "init", "-q");
    git(root, "config", "user.email", "test@example.invalid");
    git(root, "config", "user.name", "Test");
    writeFileSync(join(root, "tracked.txt"), "initial\n");
    git(root, "add", "tracked.txt");
    git(root, "commit", "-qm", "initial");
    const untrackedPath = join(root, "new.txt");
    writeFileSync(untrackedPath, "one\n");
    const first = captureRevision(root, "1.2.3");
    const unchanged = captureRevision(root, "1.2.3");
    assert.notEqual(first.code, unchanged.code, "untracked files make snapshots non-reusable without reading file contents");

    const oldTime = new Date(Date.now() - 20_000);
    utimesSync(untrackedPath, oldTime, oldTime);
    writeFileSync(untrackedPath, "two\n");
    const second = captureRevision(root, "1.2.3");
    assert.notEqual(first.code, second.code, "same-path untracked content edit must invalidate the binding");

    rmSync(untrackedPath);
    const clean = captureRevision(root, "1.2.3");
    assert.match(clean.code, /^git-/u);
    assert.deepEqual(captureRevision(root, "1.2.3"), clean);
    writeFileSync(join(root, "tracked.txt"), "changed\n");
    const changed = captureRevision(root, "1.2.3");
    assert.notEqual(clean.code, changed.code);
    git(root, "add", "tracked.txt");
    assert.notEqual(captureRevision(root, "1.2.3").code, clean.code);
    writeFileSync(join(root, "tracked.txt"), "initial\n");
    assert.notEqual(captureRevision(root, "1.2.3").code, clean.code, "staged changes must remain visible even when workspace matches HEAD");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("unavailable captures never reuse evidence revisions", () => {
  const root = mkdtempSync(join(tmpdir(), "orquesta-revision-unavailable-"));
  try {
    const first = captureRevision(root, "1.2.3");
    const state = createTaskState({
      taskId: 1,
      workspaceId: "ws-1",
      track: "STANDARD",
      kind: "implementation",
      intent: "advisory",
      revisionBinding: first,
      criteria: [{ id: "acceptance", evidenceKinds: ["executable-check"] }],
    });
    const withEvidence = recordEvidence(state, 0, {
      id: "ev-1",
      taskId: 1,
      workspaceId: "ws-1",
      criterionId: "acceptance",
      kind: "executable-check",
      result: "satisfies",
      revision: first,
      sourceRef: "call-1",
    });
    const second = captureRevision(root, "1.2.3");
    const third = captureRevision(root, "1.2.3");
    assert.notEqual(first.code, second.code);
    assert.notEqual(second.code, third.code);
    assert.deepEqual(evaluateAcceptance(withEvidence, second).staleEvidenceIds, ["ev-1"]);
    assert.deepEqual(evaluateAcceptance(withEvidence, third).staleEvidenceIds, ["ev-1"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("captureRevision makes two Git calls per captured event and skips task events", () => {
  const root = mkdtempSync(join(tmpdir(), "orquesta-revision-count-"));
  const bin = join(root, ".git", "bin");
  const countFile = join(root, ".git", "calls");
  try {
    git(root, "init", "-q");
    mkdirSync(bin);
    git(root, "config", "user.email", "test@example.invalid");
    git(root, "config", "user.name", "Test");
    writeFileSync(join(root, "file"), "ok");
    git(root, "add", "file");
    git(root, "commit", "-qm", "initial");
    const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const wrapper = join(bin, "git");
    writeFileSync(wrapper, `#!/bin/sh\nprintf x >> '${countFile}'\nexec '${realGit}' "$@"\n`);
    chmodSync(wrapper, 0o755);
    // Start the runtime with the instrumented PATH rather than relying on Bun's executable cache.
    const moduleUrl = new URL("../src/orquesta/pi-revision.ts", import.meta.url).href;
    execFileSync(process.execPath, [...(process.versions.bun ? [] : ["--input-type=module"]), "-e", `
      import { captureRevision, shouldCaptureToolResult } from ${JSON.stringify(moduleUrl)};
      for (const name of ["todo", "read", "orquesta", "bash"]) {
        if (shouldCaptureToolResult(name)) captureRevision(process.cwd(), "1.2.3");
      }
    `], { cwd: root, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.equal(readFileSync(countFile, "utf8"), "xxxx", "four events use four Git commands instead of twelve");
    const outside = captureRevision(tmpdir(), "1.2.3");
    assert.match(outside.code, /^ineligible-/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tool-result filtering excludes only todo and orquesta", () => {
  assert.equal(shouldCaptureToolResult("todo"), false);
  assert.equal(shouldCaptureToolResult("orquesta"), false);
  assert.equal(shouldCaptureToolResult("read"), true);
  assert.equal(shouldCaptureToolResult("Todo"), true);
});
