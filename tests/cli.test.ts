import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("CLI help exposes discovery, recommendation, and resolution without starting a scan", () => {
  const result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", resolve(projectRoot, "src/cli.ts"), "--help"],
    { cwd: projectRoot, encoding: "utf8" },
  );

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /discover/);
  assert.match(result.stdout, /recommend/);
  assert.match(result.stdout, /resolve/);
  assert.equal(result.stderr, "");
});
