import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { writeFileAtomic } from "../utils/atomic-write.js";

export type TaskStatus = "active" | "paused" | "completed";
export type StepStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "failed"
  | "paused";
export interface TaskStep {
  title: string;
  status: StepStatus;
  check: string;
  result: string;
}
export interface TaskRecord {
  version: 1;
  id: string;
  title: string;
  status: TaskStatus;
  permission: "inspect_only" | "implement";
  goal: string;
  scope: string;
  references: string[];
  completion: string[];
  steps: TaskStep[];
  createdAt: string;
  updatedAt: string;
  history: string;
}
const records = createRequire(import.meta.url)(
  "../templates/trellis/scripts/task-record.cjs",
) as {
  parseTask: (text: string) => TaskRecord;
  renderTask: (task: TaskRecord) => string;
  validate: (task: TaskRecord) => TaskRecord;
  safePath: (root: string, relative: string) => string;
  selectedTask: (root: string) => TaskRecord | null;
  formatContext: (task: TaskRecord) => string;
  startupContext: (root: string) => string;
};
export const { parseTask, renderTask } = records;

function taskPath(cwd: string, id: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error("Invalid task ID.");
  return records.safePath(cwd, `.trellis/tasks/${id}.md`);
}
function readTask(cwd: string, id: string): TaskRecord {
  const task = parseTask(fs.readFileSync(taskPath(cwd, id), "utf8"));
  if (task.id !== id) throw new Error("Task ID differs from its filename.");
  return task;
}
function writeTask(cwd: string, task: TaskRecord): void {
  task.updatedAt = new Date().toISOString();
  writeFileAtomic(taskPath(cwd, task.id), renderTask(task));
}
function select(cwd: string, id: string): void {
  writeFileAtomic(records.safePath(cwd, ".trellis/.current-task"), `${id}\n`);
}
function note(task: TaskRecord, message: string): void {
  task.history += `\n### ${new Date().toISOString()}\n\n${message
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")}\n`;
}
function stepAt(task: TaskRecord, number: number): TaskStep {
  if (!Number.isInteger(number) || number < 1 || number > task.steps.length)
    throw new Error("Invalid step number.");
  return task.steps[number - 1];
}
export interface CreateTaskOptions {
  title: string;
  goal: string;
  scope: string;
  references: string[];
  completion: string[];
  steps: string[];
  checks: string[];
  implement?: boolean;
  inspectOnly?: boolean;
}
export function createTask(
  options: CreateTaskOptions,
  cwd = process.cwd(),
): TaskRecord {
  if (!options.steps.length || options.checks.length !== options.steps.length)
    throw new Error("Provide exactly one --check for each --step.");
  if (options.implement && options.inspectOnly)
    throw new Error("Choose one implementation permission.");
  const base =
    options.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 80) || `task-${Date.now()}`;
  let id = base;
  for (let suffix = 2; fs.existsSync(taskPath(cwd, id)); suffix++)
    id = `${base}-${suffix}`;
  const now = new Date().toISOString();
  const task: TaskRecord = {
    version: 1,
    id,
    title: options.title,
    status: "active",
    permission: options.implement ? "implement" : "inspect_only",
    goal: options.goal,
    scope: options.scope,
    references: options.references,
    completion: options.completion,
    steps: options.steps.map((title, index) => ({
      title,
      check: options.checks[index],
      status: "pending",
      result: "",
    })),
    createdAt: now,
    updatedAt: now,
    history: "",
  };
  records.validate(task);
  records.safePath(cwd, ".trellis/.current-task");
  fs.mkdirSync(path.dirname(taskPath(cwd, id)), { recursive: true });
  writeTask(cwd, task);
  select(cwd, id);
  return task;
}

export type TaskAction =
  | { action: "list" }
  | { action: "context"; id?: string }
  | { action: "show"; id: string; history?: boolean }
  | { action: "select"; id: string }
  | { action: "pause"; id: string }
  | { action: "resume"; id: string }
  | {
      action: "set-permission";
      id: string;
      permission: "inspect_only" | "implement";
    }
  | { action: "complete"; id: string; result: string }
  | { action: "step-start"; id: string; step: number }
  | { action: "step-pause"; id: string; step: number }
  | { action: "step-resume"; id: string; step: number }
  | {
      action: "step-complete";
      id: string;
      step: number;
      result: string;
      passed: boolean;
    }
  | { action: "step-fail"; id: string; step: number; result: string };

function updateStep(
  task: TaskRecord,
  action: Extract<TaskAction, { step: number }>,
): void {
  const step = stepAt(task, action.step);
  if (step.status === "completed")
    throw new Error(
      "A completed step cannot be changed; adopt changed requirements first.",
    );
  if (action.action === "step-pause") {
    step.status = "paused";
    return;
  }
  if (action.action === "step-resume") {
    if (step.status !== "paused") throw new Error("This step is not paused.");
    step.status = "pending";
    return;
  }
  if (step.status === "paused")
    throw new Error("Resume the affected step only after the user decision.");
  if (action.action === "step-start") {
    if (task.steps.some((item) => item.status === "in_progress"))
      throw new Error(
        "Finish or pause the current step before starting another.",
      );
    step.status = "in_progress";
    return;
  }
  if (step.status !== "in_progress")
    throw new Error("Start this step before recording its check result.");
  if (!action.result.trim())
    throw new Error("A non-empty actual check result is required.");
  if (action.action === "step-complete" && action.passed !== true)
    throw new Error("Confirm that the actual check passed.");
  step.result = action.result.trim();
  step.status = action.action === "step-complete" ? "completed" : "failed";
  note(task, `Step ${action.step}: ${step.status}\n${step.result}`);
}

export function runTaskAction(action: TaskAction, cwd = process.cwd()): string {
  if (action.action === "list") {
    const root = records.safePath(cwd, ".trellis/tasks");
    if (!fs.existsSync(root)) return "No tasks.";
    return (
      fs
        .readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith(".md"))
        .map((e) => readTask(cwd, e.name.slice(0, -3)))
        .map((t) => `${t.id}\t${t.status}\t${t.title.replace(/\s+/g, " ")}`)
        .join("\n") || "No tasks."
    );
  }
  if (action.action === "context") {
    const task = action.id
      ? readTask(cwd, action.id)
      : records.selectedTask(cwd);
    return task && task.status !== "completed"
      ? records.formatContext(task)
      : "No current task. If continuing existing work, ask which task to select; do not guess from history.";
  }
  const task = readTask(cwd, action.id);
  if (action.action === "show")
    return renderTask(action.history ? task : { ...task, history: "" });
  if (task.status === "completed")
    throw new Error("A completed task cannot be changed.");
  if (action.action === "select") {
    select(cwd, task.id);
    return `Current task: ${task.id}`;
  }
  if (action.action === "pause") task.status = "paused";
  else if (action.action === "resume") task.status = "active";
  else if (action.action === "set-permission") {
    if (!["inspect_only", "implement"].includes(action.permission))
      throw new Error("Invalid permission.");
    task.permission = action.permission;
  } else {
    if (task.status === "paused")
      throw new Error("Task paused. Wait for explicit permission to resume.");
    if (action.action === "complete") {
      if (task.steps.some((step) => step.status !== "completed"))
        throw new Error("Every step needs a passing check before completion.");
      if (!action.result.trim())
        throw new Error("Record how the completion conditions were verified.");
      task.status = "completed";
      note(task, `Completion verification: ${action.result}`);
    } else updateStep(task, action);
  }
  writeTask(cwd, task);
  // A completed pointer is harmless: readers omit it, and a new selection replaces it.
  return `Task ${task.id}: ${action.action} recorded. Implementation: ${task.permission === "implement" ? "allowed" : "inspection only"}; status: ${task.status}.`;
}

/** The caller updates affected business documents before recording an adopted decision. */
export function adoptTask(
  id: string,
  proposalText: string,
  reason: string,
  affected: number[],
  cwd = process.cwd(),
): string {
  const previous = readTask(cwd, id);
  if (previous.status === "completed")
    throw new Error(
      "Create a new task for changed requirements after completion.",
    );
  if (!reason.trim() || !affected.length)
    throw new Error(
      "An adopted reason and affected step numbers are required.",
    );
  const proposal = parseTask(proposalText);
  if (proposal.id !== id)
    throw new Error("The proposal must have the same task ID.");
  for (const number of affected) stepAt(proposal, number);
  // Steps not declared affected must preserve their title/check; their current results come from the task.
  proposal.steps = proposal.steps.map((step, index) => {
    if (affected.includes(index + 1))
      return { ...step, status: "pending", result: "" };
    const old = previous.steps[index];
    if (old?.title !== step.title || old.check !== step.check)
      throw new Error(`Mark changed step ${index + 1} as affected.`);
    return { ...old };
  });
  proposal.createdAt = previous.createdAt;
  proposal.history = previous.history;
  note(
    proposal,
    `Adopted: ${reason}\nPrevious task (old checks no longer apply to affected steps):\n${renderTask({ ...previous, history: "" })}`,
  );
  proposal.permission = "inspect_only";
  proposal.status = "paused";
  writeTask(cwd, proposal);
  return `Task ${id}: adopted requirements saved; affected checks reset. Implementation paused. Wait for explicit implementation permission.`;
}

export function taskStartupContext(cwd = process.cwd()): string | null {
  return records.startupContext(cwd) || null;
}
