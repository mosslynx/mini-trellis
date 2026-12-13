import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, execFile } from "node:child_process";
import { afterEach, beforeEach, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "task-cli-"));
  fs.mkdirSync(path.join(root, ".trellis"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
function invoke(args: string[], expected = 0) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    env: {
      ...process.env,
      HOME: root,
      USERPROFILE: root,
      CODEX_THREAD_ID: "cli-session",
      CLAUDE_CODE_SESSION_ID: "",
    },
    encoding: "utf8",
    timeout: 10000,
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(expected);
  return result;
}
function run(args: string[], expected = 0) {
  return invoke(args, expected).stdout;
}

it("guides a resumed client through failed and passed checks without saving invalid flags", () => {
  run([
    "task",
    "create",
    "--title",
    "verify",
    "--goal",
    "Confirm recovery",
    "--scope",
    "Read only",
    "--reference",
    "README.md",
    "--done",
    "Match",
    "--step",
    "Compare",
    "--check",
    "Compare marker",
  ]);
  const context = () => run(["task", "context"]);
  const record = () =>
    fs.readFileSync(path.join(root, ".trellis/tasks/verify.md"));
  const pass = ["task", "step-complete", "verify", "1"];
  const fail = ["task", "step-fail", "verify", "1"];
  expect(context()).toContain("Step status: pending");
  run(["task", "step-start", "verify", "1"]);
  expect(context()).toContain("Step status: in_progress");
  const before = record();
  const error = invoke([...pass, "--check", "Compare marker"], 1).stderr;
  expect(error).toContain("task step-complete");
  expect(error).toContain("--result");
  expect(error).toContain("--passed");
  expect(run([...fail, "--help"])).not.toContain("--passed");
  invoke([...fail, "--result", "mismatch", "--passed"], 1);
  expect(record()).toEqual(before);
  run([...fail, "--result", "mismatch"]);
  expect(context()).toContain("Step status: failed");
  run(["task", "step-start", "verify", "1"]);
  run([...pass, "--result", "matched on retry", "--passed"]);
  expect(context()).not.toContain("Step status:");
  expect(run(["task", "show", "verify"])).toContain("matched on retry");
}, 30000);

it("reports live progress, task-aware recall and knowledge health without modifying records", () => {
  fs.mkdirSync(path.join(root, "docs"));
  fs.writeFileSync(
    path.join(root, "docs/a.md"),
    "Falcon84\n[broken](missing.md)",
  );
  const ref = path.join(root, "docs/z.md");
  fs.writeFileSync(ref, "Falcon84");
  run([
    "task",
    "create",
    "--title",
    "pilot",
    "--goal",
    "check",
    "--scope",
    "docs",
    "--reference",
    "docs/z.md",
    "--done",
    "All covered",
    "--step",
    "Read",
    "--check",
    "Confirm",
    "--step",
    "Next",
    "--check",
    "Compare",
    "--depends",
    "2=1",
    "--watch",
    "1=docs/z.md",
  ]);
  run(["task", "step-start", "pilot", "2"], 1);
  run(["task", "step-start", "pilot", "1"]);
  run([
    "task",
    "step-complete",
    "pilot",
    "1",
    "--passed",
    "--result",
    "checked",
  ]);
  const current = () => JSON.parse(run(["status", "--json"]));
  const revision = () => run(["task", "revision", "pilot"]);
  const before = revision();
  expect(current()).toMatchObject({
    host: "codex",
    tasks: { active: 1, completed: 0 },
    activity: { created: 1, completed: 0 },
    current: {
      permission: "inspect_only",
      progress: { passed: 1, total: 2, ready: [2] },
    },
    knowledge: { brokenLinks: 1, documents: 2 },
    incomplete: false,
  });
  expect(
    JSON.parse(run(["mem", "docs", "Falcon84", "--json"])).hits[0].path,
  ).toBe("docs/z.md");
  expect(JSON.parse(run(["mem", "check", "--json"])).issues[0].kind).toBe(
    "broken-link",
  );
  fs.writeFileSync(ref, "changed");
  expect(current().current.progress).toMatchObject({
    stale: [1],
    blocked: [2],
    passed: 0,
  });
  expect(run(["status"])).toContain("Checks passed: 0/2");
  expect(revision()).toBe(before);
  run(["task", "pause", "pilot"]);
  expect(current().current.progress).toMatchObject({
    status: "paused",
    ready: [],
    stale: [1],
  });
  run(["task", "unselect", "pilot"]);
  expect(current().current).toBeNull();
  fs.writeFileSync(path.join(root, ".trellis/tasks/bad.md"), "broken");
  const report = current();
  expect(report.incomplete).toBe(true);
  expect(report.warnings.join(" ")).toContain("bad.md");
}, 30000);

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
    "--base",
    run(["task", "revision", "example"]).trim(),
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

it("runs scoped docs, mixed and historical recall without silently widening an invalid scope", () => {
  for (const rel of ["guides/中文 note.md", "guides/archive/old.md"]) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), "probe4187 exact match");
  }
  const lookup = (...flags: string[]) =>
    JSON.parse(run(["mem", "recall", "probe4187", "--json", ...flags]));
  const hits = JSON.parse(
    run(["mem", "docs", "probe4187", "--path", "guides", "--json"]),
  ).hits;
  expect(hits).toHaveLength(1);
  expect(run(["mem", "read", hits[0].ref])).toContain("probe4187");
  expect(lookup("--path", "guides").source).toBe("all");
  expect(lookup("--source", "docs", "--path", "guides").hits).toHaveLength(2);
  expect(lookup("--source", "history").hits).toHaveLength(0);
  for (const flags of [
    ["--path"],
    ["--source", "bad"],
    ["--source", "history", "--path", "guides"],
  ])
    run(["mem", "recall", "probe4187", ...flags], 2);
  run(["mem", "docs", "probe4187", "--source", "all"], 2);
}, 30000);

it("accepts exactly one competing decision based on the same snapshot", async () => {
  run([
    "task",
    "create",
    "--title",
    "alpha",
    "--goal",
    "contract",
    "--scope",
    "docs/",
    "--reference",
    "docs/a.md",
    "--done",
    "verified",
    "--step",
    "Check",
    "--check",
    "old rule",
  ]);
  const { revision, markdown } = JSON.parse(
    run(["task", "snapshot", "alpha"]),
  ) as { revision: string; markdown: string };
  const proposals = ["a", "b"].map((name) => {
    const file = path.join(root, name + ".md");
    fs.writeFileSync(
      file,
      markdown.replace("> docs/\n", "> docs/" + name + ".md only\n"),
    );
    return file;
  });
  const attempts = await Promise.all(
    proposals.map(
      (file) =>
        new Promise<string>((resolve) => {
          execFile(
            process.execPath,
            [
              cli,
              "task",
              "adopt",
              "alpha",
              "--base",
              revision,
              "--from",
              file,
              "--reason",
              "narrow scope",
              "--affected",
              "1",
            ],
            { cwd: root },
            (error, _out, err) => resolve(error ? err : "ok"),
          );
        }),
    ),
  );
  expect(attempts.filter((value) => value === "ok")).toHaveLength(1);
  expect(attempts.join(" ")).toMatch(/changed|busy/);
  const winner = attempts.indexOf("ok") === 0 ? "a" : "b";
  const current = run(["task", "show", "alpha"]);
  expect(current).toContain("docs/" + winner + ".md only");
  expect(current).toContain("Permission: inspect_only");
  expect(current).toContain("Status: paused");
}, 30000);
