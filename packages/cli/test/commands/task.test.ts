import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  adoptTask,
  createTask,
  parseTask,
  renderTask,
  runTaskAction,
  taskStartupContext,
} from "../../src/commands/task.js";

describe("task records", () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "mini-task-"));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
  function create() {
    return createTask(
      {
        title: "Example",
        goal: "Goal",
        scope: "src/",
        references: ["docs/contract.md"],
        completion: ["Contract and tests agree"],
        steps: ["Inspect", "Implement"],
        checks: ["Compare contract", "Run tests"],
      },
      root,
    );
  }
  function file(id: string) {
    return path.join(root, ".trellis/tasks", id + ".md");
  }
  function current(id: string) {
    return parseTask(fs.readFileSync(file(id), "utf8"));
  }
  it("uses editable Markdown as the single record and defaults to inspection only", () => {
    const task = create();
    const text = fs.readFileSync(file(task.id), "utf8");
    expect(text).not.toContain('"steps"');
    fs.writeFileSync(
      file(task.id),
      text.replace("> Inspect", "> Read current contract"),
    );
    expect(taskStartupContext(root)).toContain("Read current contract");
    expect(taskStartupContext(root)).toContain("inspection only");
    expect(taskStartupContext(root)).not.toContain("Contract and tests agree");
  });
  it("does not guess or read old tasks without a pointer", () => {
    const task = create();
    fs.unlinkSync(path.join(root, ".trellis/.current-task"));
    fs.writeFileSync(file(task.id), "broken historical record");
    expect(taskStartupContext(root)).toBeNull();
    expect(runTaskAction({ action: "context" }, root)).toContain(
      "ask which task",
    );
  });
  it("rejects missing checks and incomplete scope before writing", () => {
    expect(() =>
      createTask(
        {
          title: "Bad",
          goal: "",
          scope: "",
          references: [],
          completion: [],
          steps: ["One"],
          checks: [],
        },
        root,
      ),
    ).toThrow();
    expect(fs.existsSync(path.join(root, ".trellis"))).toBe(false);
  });
  it("requires passing checks, preserves failed attempts and excludes completed tasks", () => {
    const { id } = create();
    expect(() =>
      runTaskAction(
        { action: "step-complete", id, step: 1, result: "ok", passed: true },
        root,
      ),
    ).toThrow(/Start this step/);
    runTaskAction({ action: "step-start", id, step: 1 }, root);
    runTaskAction(
      { action: "step-fail", id, step: 1, result: "Wrong formula" },
      root,
    );
    runTaskAction({ action: "step-start", id, step: 1 }, root);
    expect(taskStartupContext(root)).toContain("Wrong formula");
    expect(() =>
      runTaskAction(
        { action: "step-complete", id, step: 1, result: "ok", passed: false },
        root,
      ),
    ).toThrow(/actual check/);
    for (const step of [1, 2]) {
      if (step === 2) runTaskAction({ action: "step-start", id, step }, root);
      expect(
        runTaskAction(
          {
            action: "step-complete",
            id,
            step,
            result: "pnpm test passed",
            passed: true,
          },
          root,
        ).length,
      ).toBeLessThan(250);
    }
    runTaskAction(
      {
        action: "complete",
        id,
        result: "All conditions checked against contract",
      },
      root,
    );
    expect(current(id).history).toContain("Wrong formula");
    expect(taskStartupContext(root)).toBeNull();
    expect(() => runTaskAction({ action: "resume", id }, root)).toThrow(
      /completed/,
    );
  });
  it("keeps whole-task pause and implementation permission independent", () => {
    const { id } = create();
    runTaskAction({ action: "pause", id }, root);
    runTaskAction(
      { action: "set-permission", id, permission: "implement" },
      root,
    );
    expect(() =>
      runTaskAction({ action: "step-start", id, step: 1 }, root),
    ).toThrow(/paused/);
    runTaskAction(
      { action: "set-permission", id, permission: "inspect_only" },
      root,
    );
    runTaskAction({ action: "resume", id }, root);
    expect(current(id).permission).toBe("inspect_only");
  });
  it("pauses affected steps while permitting unrelated checks", () => {
    const { id } = create();
    runTaskAction({ action: "step-start", id, step: 1 }, root);
    runTaskAction({ action: "step-pause", id, step: 1 }, root);
    expect(() =>
      runTaskAction({ action: "step-start", id, step: 1 }, root),
    ).toThrow(/Resume/);
    runTaskAction({ action: "step-start", id, step: 2 }, root);
    expect(taskStartupContext(root)).toContain("2. Implement");
    expect(taskStartupContext(root)).toContain("Some steps are paused");
  });
  it("adoption retains old evidence but resets affected checks and permission", () => {
    const { id } = create();
    runTaskAction({ action: "step-start", id, step: 1 }, root);
    runTaskAction(
      {
        action: "step-complete",
        id,
        step: 1,
        result: "old formula passes",
        passed: true,
      },
      root,
    );
    const proposal = current(id);
    proposal.goal = "Adopt new formula";
    proposal.steps[0].check = "Check new formula";
    adoptTask(id, renderTask(proposal), "User adopted new formula", [1], root);
    const changed = current(id);
    expect(changed.permission).toBe("inspect_only");
    expect(changed.status).toBe("paused");
    expect(changed.steps[0].status).toBe("pending");
    expect(changed.steps[0].result).toBe("");
    expect(changed.history).toContain("old formula passes");
    expect(taskStartupContext(root)).not.toContain("old formula passes");
    expect(taskStartupContext(root)).toContain("STOP");
  });
  it("does not discard manually added unsupported text", () => {
    const { id } = create();
    const before = fs
      .readFileSync(file(id), "utf8")
      .replace("# Task", "# Task\nCustom important text");
    fs.writeFileSync(file(id), before);
    expect(() => runTaskAction({ action: "pause", id }, root)).toThrow(
      /header/,
    );
    expect(fs.readFileSync(file(id), "utf8")).toBe(before);
    expect(taskStartupContext(root)).toContain("Task recovery failed");
  });
  it("bounds restored text without losing pause or permission", () => {
    const { id } = create();
    const task = current(id);
    task.title = "Long ".repeat(1000);
    task.goal = "CURRENT_GOAL ".repeat(1000);
    task.scope = "Scope ".repeat(1000);
    task.references = ["a/".repeat(2000)];
    task.steps[0].check = "Check ".repeat(2000);
    task.status = "paused";
    task.history = "OLD HISTORY".repeat(2000);
    fs.writeFileSync(file(id), renderTask(task));
    const context = taskStartupContext(root) ?? "";
    expect(context.length).toBeLessThan(1600);
    expect(context).toContain("STOP");
    expect(context).toContain("inspection only");
    expect(context).toContain("Goal: CURRENT_GOAL");
    expect(context).not.toContain("OLD HISTORY");
  });
});
