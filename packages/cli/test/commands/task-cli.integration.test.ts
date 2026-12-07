import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "task-cli-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
function run(args: string[], expected = 0) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 10000,
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(expected);
  return result.stdout;
}

it("built CLI creates, checks, adopts, resumes and completes a task", () => {
  run([
    "task",
    "create",
    "--title",
    "example",
    "--goal",
    "Match contract",
    "--scope",
    "src/",
    "--reference",
    "docs/current.md",
    "--done",
    "Contract checked",
    "--step",
    "Check",
    "--check",
    "Compare formula",
  ]);
  expect(run(["task", "context"])).toContain("inspection only");
  run(["task", "step-start", "example", "1"]);
  run(["task", "step-complete", "example", "1", "--result", "checked"], 1);
  run([
    "task",
    "step-complete",
    "example",
    "1",
    "--result",
    "checked against old formula",
    "--passed",
  ]);
  const proposal = run(["task", "show", "example"]).replace(
    "> Compare formula",
    "> Compare adopted formula",
  );
  fs.writeFileSync(path.join(root, "revised.md"), proposal);
  run([
    "task",
    "adopt",
    "example",
    "--from",
    "revised.md",
    "--reason",
    "User adopted corrected formula",
    "--affected",
    "1",
  ]);
  expect(run(["task", "context"])).toContain("STOP");
  expect(run(["task", "show", "example"])).not.toContain(
    "checked against old formula",
  );
  expect(run(["task", "show", "example", "--history"])).toContain(
    "checked against old formula",
  );
  run(["task", "step-start", "example", "1"], 1);
  run(["task", "permission", "example", "implement"]);
  run(["task", "resume", "example"]);
  run(["task", "step-start", "example", "1"]);
  run([
    "task",
    "step-complete",
    "example",
    "1",
    "--result",
    "New formula checked",
    "--passed",
  ]);
  run([
    "task",
    "complete",
    "example",
    "--result",
    "Contract and implementation agree",
  ]);
  expect(run(["task", "context"])).not.toContain("Current task: example");
});

it("built docs command returns only the requested document", () => {
  fs.mkdirSync(path.join(root, "docs/archive"), { recursive: true });
  fs.writeFileSync(path.join(root, "docs/current.md"), "Current retry policy");
  fs.writeFileSync(path.join(root, "docs/archive/old.md"), "Old retry policy");
  const result = JSON.parse(
    run(["mem", "docs", "retry", "--path", "docs/current.md", "--json"]),
  );
  expect(result.hits.map((hit: { path: string }) => hit.path)).toEqual([
    "docs/current.md",
  ]);
});
