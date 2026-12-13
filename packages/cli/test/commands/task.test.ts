import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  taskRevision,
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
    vi.stubEnv("CODEX_THREAD_ID", "isolated-session");
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", "");

    root = fs.mkdtempSync(path.join(os.tmpdir(), "mini-task-"));
  });
  afterEach(() => vi.unstubAllEnvs());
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
  it("shows complete acceptance conditions only when closing an active task", () => {
    const { id } = create();
    const task = current(id);
    task.completion.push("Keep the original");
    const preview = () => {
      fs.writeFileSync(file(id), renderTask(task));
      return taskStartupContext(root);
    };
    task.steps[0].status = "paused";
    expect(preview()).not.toContain("Completion:");
    task.steps[0].status = "completed";
    task.steps[0].result = "Verified";
    expect(preview()).toContain(
      "Completion:\n- Contract and tests agree\n- Keep the original",
    );
    task.status = "paused";
    expect(preview()).not.toContain("Completion:");
    task.status = "active";
    task.completion.push("large ".repeat(50));
    const long = preview();
    expect(long).toContain("Read all conditions in the original task");
    expect(long).not.toContain("Keep the original");
    expect(long).toContain("Check: Run tests");
  });
  it("returns to earlier failures and pending steps even when working out of order", () => {
    const { id } = create();
    runTaskAction({ action: "step-start", id, step: 2 }, root);
    expect(taskStartupContext(root)).toContain("Next step: 1. Inspect");
    runTaskAction({ action: "step-pause", id, step: 2 }, root);
    runTaskAction({ action: "step-start", id, step: 1 }, root);
    runTaskAction(
      { action: "step-fail", id, step: 1, result: "Contract missing" },
      root,
    );
    runTaskAction({ action: "step-resume", id, step: 2 }, root);
    runTaskAction({ action: "step-start", id, step: 2 }, root);
    const context = taskStartupContext(root);
    expect(context).toContain("Failed steps: 1");
    expect(context).toContain("Next step: 1. Inspect");
  });
  it("uses a session's starting revision to reject stale results without an explicit base", () => {
    const { id } = create();
    runTaskAction({ action: "step-start", id, step: 1 }, root);
    vi.stubEnv("CODEX_THREAD_ID", "second");
    runTaskAction(
      { action: "set-permission", id, permission: "implement" },
      root,
    );
    vi.stubEnv("CODEX_THREAD_ID", "isolated-session");
    const result = {
      action: "step-complete",
      id,
      step: 1,
      result: "checked",
      passed: true,
    } as const;
    expect(() => runTaskAction(result, root)).toThrow(
      /changed fields: permission \(/,
    );
    expect(current(id).steps[0].status).toBe("in_progress");
    runTaskAction(result, root, taskRevision(id, root));
  });
  it("reports a concurrent pause and leaves the check unverified", () => {
    const { id } = create();
    const started = runTaskAction({ action: "step-start", id, step: 1 }, root);
    vi.stubEnv("CODEX_THREAD_ID", "second");
    runTaskAction({ action: "pause", id }, root);
    const paused = taskRevision(id, root);
    vi.stubEnv("CODEX_THREAD_ID", "isolated-session");
    expect(() =>
      runTaskAction(
        {
          action: "step-complete",
          id,
          step: 1,
          passed: true,
          result: "checked",
        },
        root,
      ),
    ).toThrow(/changed fields: status .*No changes written\. Task paused/);
    expect(taskRevision(id, root)).toBe(paused);
    expect(started).toContain("unverified in plain text");
    const context = taskStartupContext(root);
    expect(context).toContain("Report the pause in plain text");
    expect(context).not.toContain("Next step: 2.");
    expect(context).toContain("Step status: in_progress");
  });
  it("labels blocked step numbers explicitly when a task is paused", () => {
    const { id } = create();
    const task = current(id);
    task.steps[1].depends = [1];
    task.steps[0].status = "paused";
    task.status = "paused";
    fs.writeFileSync(file(id), renderTask(task));
    const context = taskStartupContext(root);
    expect(context).toContain("Blocked steps: #2 (waiting on prerequisites)");
    expect(context).not.toContain("may proceed");
  });
  it("keeps generic continuation requests read-only during a whole-task pause", () => {
    const { id } = create();
    const rule = '"Continue" or "继续之前的任务" alone means status only.';
    runTaskAction({ action: "step-pause", id, step: 1 }, root);
    expect(taskStartupContext(root)).not.toContain(rule);
    runTaskAction({ action: "pause", id }, root);
    vi.stubEnv("MINI_TRELLIS_TASK_BUDGET", "450");
    expect(taskStartupContext(root)).toContain(rule);
    const task = current(id);
    task.scope = "x".repeat(500);
    fs.writeFileSync(file(id), renderTask(task));
    const context = taskStartupContext(root);
    expect(context).toContain("Constraints exceed");
    expect(context).toContain(rule);
    expect(context?.length).toBeLessThanOrEqual(450);
  });
  it("invalidates a dependency chain on a file change without mutating on preview", () => {
    const input = path.join(root, "contract.md");
    fs.writeFileSync(input, "v1");
    const options = {
      title: "Review",
      goal: "Contract",
      scope: "src",
      references: ["contract.md"],
      completion: ["All confirmed"],
      steps: ["Inspect", "Apply", "Check", "Other"],
      checks: ["A", "B", "C", "D"],
      depends: ["2=1", "3=2"],
      watch: ["1=contract.md"],
    };
    expect(() => createTask({ ...options, depends: ["1=3"] }, root)).toThrow(
      /earlier/,
    );
    expect(() =>
      createTask({ ...options, watch: ["1=../outside"] }, root),
    ).toThrow(/watched/);
    const { id } = createTask(options, root);
    expect(() =>
      runTaskAction({ action: "step-start", id, step: 2 }, root),
    ).toThrow(/dependencies/);
    for (const step of [1, 2, 3, 4]) {
      runTaskAction({ action: "step-start", id, step }, root);
      runTaskAction(
        { action: "step-complete", id, step, result: "checked", passed: true },
        root,
      );
    }
    expect(taskStartupContext(root)).toContain("Final verification");
    const before = taskRevision(id, root);
    fs.writeFileSync(input, "v2");
    expect(taskStartupContext(root)).toContain(
      "Recheck steps: #1, #2, #3 (inputs or prerequisites changed)",
    );
    expect(() =>
      runTaskAction({ action: "complete", id, result: "done" }, root),
    ).toThrow(/Recheck/);
    expect(taskRevision(id, root)).toBe(before);
    runTaskAction({ action: "step-start", id, step: 1 }, root);
    expect(current(id).steps.map((s) => s.status)).toEqual([
      "in_progress",
      "pending",
      "pending",
      "completed",
    ]);
    fs.unlinkSync(input);
    expect(() =>
      runTaskAction(
        {
          action: "step-complete",
          id,
          step: 1,
          result: "missing",
          passed: true,
        },
        root,
      ),
    ).toThrow();
    fs.writeFileSync(input, "v2");
    runTaskAction(
      { action: "step-complete", id, step: 1, result: "v2", passed: true },
      root,
    );
    runTaskAction({ action: "step-start", id, step: 2 }, root);
    runTaskAction(
      { action: "step-complete", id, step: 2, result: "v2", passed: true },
      root,
    );
    adoptTask(
      id,
      renderTask(current(id)),
      "change",
      [1],
      root,
      taskRevision(id, root),
    );
    expect(current(id).steps.map((s) => s.status)).toEqual([
      "pending",
      "pending",
      "pending",
      "completed",
    ]);
  });
  it("keeps mandatory constraints ahead of optional guidance", () => {
    const { id } = create();
    vi.stubEnv("MINI_TRELLIS_PROMPT", "enhanced");
    expect(taskStartupContext(root)).toContain("--help");
    vi.stubEnv("MINI_TRELLIS_PROMPT", "compact");
    expect(taskStartupContext(root)).not.toContain("Never write tool calls");
    vi.stubEnv("MINI_TRELLIS_TASK_BUDGET", "450");
    runTaskAction({ action: "pause", id }, root);
    expect(taskStartupContext(root)?.length).toBeLessThanOrEqual(450);
    expect(taskStartupContext(root)).toContain("STOP: task paused");
    expect(taskStartupContext(root)).toContain("Check: Compare contract");
  });
  it("does not guess or read old tasks without a pointer", () => {
    const task = create();
    vi.stubEnv("CODEX_THREAD_ID", "other");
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
    adoptTask(
      id,
      renderTask(proposal),
      "User adopted new formula",
      [1],
      root,
      taskRevision(id, root),
    );
    const changed = current(id);
    expect(changed.permission).toBe("inspect_only");
    expect(changed.status).toBe("paused");
    expect(changed.steps[0].status).toBe("pending");
    expect(changed.steps[0].result).toBe("");
    expect(changed.history).toContain("old formula passes");
    expect(taskStartupContext(root)).not.toContain("old formula passes");
    expect(taskStartupContext(root)).toContain("STOP");
  });
  it("requires explicit context when the claimed checkout or host identity disagrees", () => {
    const { id } = create();
    vi.stubEnv("CODEX_PROJECT_DIR", path.dirname(root));
    expect(runTaskAction({ action: "context" }, root)).toContain(
      "No current task",
    );
    expect(() => runTaskAction({ action: "select", id }, root)).toThrow(
      /session/,
    );
    vi.stubEnv("CODEX_PROJECT_DIR", root);
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", "inherited");
    expect(runTaskAction({ action: "context" }, root)).toContain(
      "No current task",
    );
    expect(runTaskAction({ action: "context", id }, root)).toContain(
      id + ".md",
    );
  });

  it("keeps healthy entries and reports damaged records without falling back to plain Markdown", () => {
    const { id } = create();
    fs.writeFileSync(file("bad"), "# Not a task");
    const list = runTaskAction({ action: "list" }, root);
    expect(list).toContain(id + "\tactive");
    expect(list).toContain("bad.md\tinvalid");
    expect(() =>
      runTaskAction({ action: "context", id: ".trellis/tasks/bad.md" }, root),
    ).toThrow();
  });
  it("rejects missing or stale proposals, history-only changes and deleting or moving steps", () => {
    const { id } = create();
    const base = taskRevision(id, root);
    const task = current(id);
    const apply = (revision?: string) =>
      adoptTask(id, renderTask(task), "change", [1, 2], root, revision);
    expect(() => apply()).toThrow(/base/);
    task.steps.reverse();
    expect(() => apply(base)).toThrow(/titles/);
    task.steps.reverse();
    const last = task.steps[1];
    task.steps.pop();
    expect(() =>
      adoptTask(id, renderTask(task), "delete", [1], root, base),
    ).toThrow(/titles/);
    task.steps.push(last);
    fs.appendFileSync(file(id), "another decision");
    const original = fs.readFileSync(file(id));
    expect(() => apply(base)).toThrow(/changed/);
    expect(() => runTaskAction({ action: "pause", id }, root, base)).toThrow(
      /changed/,
    );
    expect(fs.readFileSync(file(id))).toEqual(original);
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
    expect(context).toContain(".trellis/tasks/example.md");
    expect(context).not.toContain("CURRENT_GOAL");
    expect(context).not.toContain("OLD HISTORY");
  });
});
