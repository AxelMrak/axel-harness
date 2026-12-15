import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { RevisionBinding } from "./types.ts";

function digest(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 40);
}

/** Captures a conservative Git revision without reading untracked file contents. */
export function captureRevision(cwd: string, piVersion: string): RevisionBinding {
  const environment = `pi-${piVersion.replace(/[^A-Za-z0-9.-]/gu, "-")}-node-${process.versions.node.replace(/[^A-Za-z0-9.-]/gu, "-")}`;
  try {
    const root = resolve(cwd);
    const run = (args: string[], encoding: BufferEncoding | null = "utf8") => execFileSync("git", args, {
      cwd: root,
      encoding,
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 32 * 1024 * 1024,
    }) as string | Buffer;
    const status = run(["status", "--porcelain=v2", "--branch", "--untracked-files=all", "-z"]) as string;
    const records = status.split("\0");
    const head = records.find((record) => record.startsWith("# branch.oid "))?.slice("# branch.oid ".length);
    if (!head || head === "(initial)") throw new Error("Git HEAD is unavailable");
    // Untracked content is intentionally unread; each such snapshot is therefore non-reusable.
    if (records.some((record) => record.startsWith("? "))) {
      return { code: `ineligible-${randomUUID()}`, environment };
    }
    // Porcelain v2 includes the index object IDs, even if unstaged edits undo the staged diff.
    const diff = run(["diff", "--no-ext-diff", "--no-textconv", "--binary", "HEAD", "--"], null) as Buffer;
    return { code: `git-${digest(Buffer.concat([Buffer.from(status), diff]))}`, environment };
  } catch {
    // An unavailable or uncertain Git snapshot must never masquerade as a reusable revision.
    return { code: `ineligible-${randomUUID()}`, environment };
  }
}

export function shouldCaptureToolResult(toolName: string): boolean {
  return toolName !== "todo" && toolName !== "orquesta";
}
