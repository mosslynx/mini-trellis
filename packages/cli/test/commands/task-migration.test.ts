import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi, afterEach, beforeEach, expect, it } from "vitest";
import { createTask, taskStartupContext } from "../../src/commands/task.js";
import {
  buildTasksConvergePlan,
  convergeTasks,
} from "../../src/commands/migrate-tasks.js";

let root: string;
beforeEach(() => {
  vi.stubEnv("CODEX_THREAD_ID", "isolated-session");
  vi.stubEnv("CLAUDE_CODE_SESSION_ID", "");

  root = fs.mkdtempSync(path.join(os.tmpdir(), "task-migrate-"));
});
afterEach(() => vi.unstubAllEnvs());
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it("keeps Markdown task records and their selection while migrating legacy directories", () => {
  const task = createTask(
    {
      title: "Current",
      goal: "Goal",
      scope: "src",
      references: ["docs/current.md"],
      completion: ["Tests pass"],
      steps: ["Check"],
      checks: ["test"],
    },
    root,
  );
  const record = path.join(root, ".trellis/tasks", task.id + ".md");
  const before = fs.readFileSync(record, "utf8");
  fs.mkdirSync(path.join(root, ".trellis/tasks/legacy/research"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(root, ".trellis/tasks/legacy/research/note.md"),
    "Original research",
  );
  const report = convergeTasks(root, buildTasksConvergePlan(root), "archive");
  expect(report.preservedTaskRecords).toEqual([task.id + ".md"]);
  expect(report.currentTaskPointerCleared).toBe(false);
  expect(fs.readFileSync(record, "utf8")).toBe(before);
  expect(taskStartupContext(root)).toContain("Current task: Current");
  expect(
    fs.readFileSync(
      path.join(root, ".trellis/research/legacy/research/note.md"),
      "utf8",
    ),
  ).toBe("Original research");
});

it("preserves an unknown selection rather than silently clearing it", () => {
  fs.mkdirSync(path.join(root, ".trellis/tasks"), { recursive: true });
  fs.writeFileSync(path.join(root, ".trellis/.current-task"), "unknown");
  const report = convergeTasks(root, buildTasksConvergePlan(root), "archive");
  expect(report.currentTaskPointerCleared).toBe(false);
  expect(
    fs.readFileSync(path.join(root, ".trellis/.current-task"), "utf8"),
  ).toBe("unknown");
});
