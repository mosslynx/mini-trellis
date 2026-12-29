import { createHash } from "node:crypto";
import {
  managedId,
  planCommand,
  previewPlan,
  sessionHost,
  sessionId,
} from "./task-plans.js";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { writeFileAtomic } from "../utils/atomic-write.js";
import { MANIFEST_PATH } from "../utils/managed-manifest.js";
import { ManagedAssetConflict } from "../utils/managed-path-safety.js";
import {
  resolveProjectInstallation,
  type ProjectInstallation,
} from "../utils/managed-paths.js";

function assertTasksAllowed(
  cwd: string,
  installation: ProjectInstallation = resolveProjectInstallation(cwd),
): void {
  if (installation.kind === "corrupt") {
    throw new ManagedAssetConflict(MANIFEST_PATH, installation.detail);
  }
  if (installation.kind === "t3-discussion") {
    throw new Error(
      "mini-trellis task is not used in the t3-discussion profile (no .trellis/tasks/ state machine).",
    );
  }
}

export type TaskStatus = "active" | "paused" | "completed";
export type StepStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "failed"
  | "paused";
export interface TaskStep {
  depends?: number[];
  watch?: string[];
  digest?: string;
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
  readTask: (root: string, id: string) => { task: TaskRecord; data: Buffer };
  formatContext: (task: TaskRecord, root: string) => string;
  reviewSteps: (
    task: TaskRecord,
    root: string,
  ) => {
    ready: number[];
    stale: number[];
    blocked: number[];
    failed: number[];
    paused: number[];
    passed: number;
  };
  digestInputs: (root: string, files: string[]) => string;
  startupContext: (root: string) => string;
};
export const { parseTask, renderTask, reviewSteps, safePath } = records;

function taskPath(cwd: string, id: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error("Invalid task ID.");
  return records.safePath(cwd, `.trellis/tasks/${id}.md`);
}
export function readTask(cwd: string, id: string): TaskRecord {
  return records.readTask(cwd, id).task;
}
export function taskSnapshot(
  id: string,
  cwd = process.cwd(),
): { revision: string; markdown: string } {
  assertTasksAllowed(cwd);
  const { task, data } = records.readTask(cwd, id);
  return {
    revision: createHash("sha256").update(data).digest("hex"),
    markdown: renderTask({ ...task, history: "" }),
  };
}
export function taskRevision(id: string, cwd = process.cwd()): string {
  assertTasksAllowed(cwd);
  return createHash("sha256")
    .update(records.readTask(cwd, id).data)
    .digest("hex");
}

// Keep only hashes in the runtime receipt. The task remains the sole source of text.
function fieldDigests(task: TaskRecord): Record<string, string> {
  const fields = [
    "title",
    "goal",
    "scope",
    "permission",
    "status",
    "references",
    "completion",
    "steps",
    "history",
  ] as const;
  return Object.fromEntries(
    fields.map((key) => [
      key,
      createHash("sha256").update(JSON.stringify(task[key])).digest("hex"),
    ]),
  );
}

function withTaskLock<T>(
  cwd: string,
  id: string,
  apply: () => T,
  expected?: string,
  fields?: Record<string, string>,
): T {
  taskPath(cwd, id);
  const lock = records.safePath(cwd, `.trellis/.runtime/task-locks/${id}.lock`);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error(
        `Task busy: ${lock}. Retry after the writer finishes. Check for an interrupted writer before removing a stale lock.`,
      );
    throw error;
  }
  try {
    const owner = path.join(lock, "owner.json");
    fs.writeFileSync(
      owner,
      JSON.stringify({ pid: process.pid, since: new Date().toISOString() }),
      { flag: "wx" },
    );
    try {
      if (expected !== undefined) checkRevision(cwd, id, expected, fields);
      return apply();
    } finally {
      fs.unlinkSync(owner);
    }
  } finally {
    fs.rmdirSync(lock);
  }
}
function checkRevision(
  cwd: string,
  id: string,
  expected: string,
  fields?: Record<string, string>,
): void {
  const { task, data } = records.readTask(cwd, id);
  const actual = createHash("sha256").update(data).digest("hex");
  if (actual === expected) return;
  const changed = fields
    ? Object.entries(fieldDigests(task))
        .filter(([key, hash]) => fields[key] !== hash)
        .map(([key]) => key)
    : [];
  const detail = changed.length ? ` fields: ${changed.join(", ")}` : "";
  const guidance =
    task.status === "paused"
      ? "Task paused. Report the pause in plain text and wait for explicit permission to resume."
      : task.status === "completed"
        ? "Task already completed. Review the recorded results."
        : "Re-read the original and recheck scope, permission and results before retrying with --base.";
  throw new Error(
    `Task ${id} changed${detail} (${expected.slice(0, 12)} -> ${actual.slice(0, 12)}). No changes written. ${guidance}`,
  );
}
function writeTask(cwd: string, task: TaskRecord, expected?: string): void {
  task.updatedAt = new Date().toISOString();
  const file = taskPath(cwd, task.id);
  const content = renderTask(task);
  parseTask(content);
  if (expected !== undefined) checkRevision(cwd, task.id, expected);
  writeFileAtomic(file, content);
  if (fs.readFileSync(file, "utf8") !== content)
    throw new Error(
      "Task verification failed. Check the original before retrying.",
    );
}
function sourceFor(id: string): string {
  if (/^[a-z0-9][a-z0-9-]*$/.test(id)) return `.trellis/tasks/${id}.md`;
  if (!/\.md$/i.test(id)) throw new Error("Invalid task ID or Markdown path.");
  return id.replaceAll("\\", "/");
}
function select(cwd: string, id: string): void {
  const source = sourceFor(id);
  const managed = managedId(source);
  if (managed && readTask(cwd, managed).status === "completed")
    throw new Error("A completed task cannot be selected.");
  planCommand(cwd, "select", source);
}

interface TaskPage<T> {
  scope: string;
  candidates: T[];
  issues: { source: string; detail?: string; status?: string }[];
  next_offset?: number;
}
interface ManagedCandidate {
  source: string;
  title: string;
  status: TaskStatus;
  goal: string;
}
interface TaskSearch {
  managed: TaskPage<ManagedCandidate>;
  plans: TaskPage<{ source: string; first_line: string }>;
}
export function findTasks(
  cwd: string,
  offset = 0,
  query = "",
  visit?: (task: TaskRecord) => void,
): TaskSearch {
  assertTasksAllowed(cwd);
  return findTasksPage(cwd, offset, query, visit);
}

function findTasksPage(
  cwd: string,
  offset = 0,
  query = "",
  visit?: (task: TaskRecord) => void,
): TaskSearch {
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw new Error("Expected a non-negative offset.");
  const scope = ".trellis/tasks";
  const candidates: ManagedCandidate[] = [];
  const issues: { source: string; detail: string }[] = [];
  const matches = (s: string): boolean =>
    s.toLowerCase().includes(query.toLowerCase());
  let next_offset: number | undefined;
  try {
    const dir = records.safePath(cwd, scope);
    if (fs.existsSync(dir)) {
      const files = fs
        .readdirSync(dir)
        .filter((f) => /\.md$/i.test(f))
        .sort();
      if (files.length > offset + 100) next_offset = offset + 100;
      for (const name of files.slice(offset, offset + 100)) {
        const source = scope + "/" + name;
        try {
          const id = managedId(source);
          if (!id) throw new Error("Invalid task filename.");
          const record = readTask(cwd, id);
          visit?.(record);
          const { title, status, goal } = record;
          if (matches([source, title, goal].join(" ")))
            candidates.push({
              source,
              title: title.slice(0, 320),
              status,
              goal: goal.slice(0, 320),
            });
        } catch (error) {
          issues.push({ source, detail: String(error) });
        }
      }
    }
  } catch (error) {
    issues.push({ source: scope, detail: String(error) });
  }
  const managed = { scope, candidates, issues, next_offset };
  const work = ".trellis/work";
  try {
    if (!fs.existsSync(records.safePath(cwd, work)))
      return {
        managed,
        plans: {
          scope: work,
          candidates: [],
          issues: [],
          next_offset: undefined,
        },
      };
    const page = planCommand(cwd, "list", undefined, offset);
    return {
      managed,
      plans: {
        scope: work,
        candidates: page.candidates.filter((p) =>
          matches(p.source + " " + p.first_line),
        ),
        issues: page.issues,
        next_offset: page.next_offset,
      },
    };
  } catch (error) {
    return {
      managed,
      plans: {
        scope: work,
        candidates: [],
        issues: [{ source: work, detail: String(error) }],
        next_offset: undefined,
      },
    };
  }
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
export function taskInventory(
  cwd: string,
  visit?: (task: TaskRecord) => void,
  installation?: ProjectInstallation,
): {
  managed: number;
  plans: number;
  issues: string[];
  legacy?: string;
} {
  assertTasksAllowed(cwd, installation);
  let offset: number | undefined = 0;
  let managed = 0;
  let plans = 0;
  const issues: string[] = [];
  do {
    const page = findTasksPage(cwd, offset, "", visit);
    managed += page.managed.candidates.length;
    plans += page.plans.candidates.length;
    for (const item of [...page.managed.issues, ...page.plans.issues])
      issues.push(
        item.source + ": " + (item.detail ?? item.status ?? "unreadable"),
      );
    offset = page.managed.next_offset ?? page.plans.next_offset;
  } while (offset !== undefined);
  let legacy: string | undefined;
  try {
    const pointer = records.safePath(cwd, ".trellis/.current-task");
    if (fs.existsSync(pointer)) {
      if (!fs.lstatSync(pointer).isFile())
        throw new Error("Invalid legacy pointer.");
      const id = fs.readFileSync(pointer, "utf8").trim();
      if (readTask(cwd, id).status !== "completed") legacy = id;
    }
  } catch (error) {
    issues.push(".trellis/.current-task: " + String(error));
  }
  return { managed, plans, issues, legacy };
}

export interface CreateTaskOptions {
  title: string;
  goal: string;
  scope: string;
  references: string[];
  completion: string[];
  steps: string[];
  checks: string[];
  depends?: string[];
  watch?: string[];
  implement?: boolean;
  inspectOnly?: boolean;
}
export function createTask(
  options: CreateTaskOptions,
  cwd = process.cwd(),
): TaskRecord {
  assertTasksAllowed(cwd);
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
  for (const entry of options.depends ?? []) {
    const match = /^(\d+)=(\d+(?:,\d+)*)$/.exec(entry);
    if (!match) throw new Error("Use --depends 3=1,2");
    const step = stepAt(task, Number(match[1]));
    step.depends = [
      ...(step.depends ?? []),
      ...match[2].split(",").map(Number),
    ];
  }
  for (const entry of options.watch ?? []) {
    const match = /^(\d+)=(.+)$/.exec(entry);
    if (!match) throw new Error("Use --watch 1=src/file.ts");
    const step = stepAt(task, Number(match[1]));
    step.watch = [...(step.watch ?? []), match[2].replaceAll("\\", "/")];
  }
  records.validate(task);
  fs.mkdirSync(path.dirname(taskPath(cwd, id)), { recursive: true });
  withTaskLock(cwd, id, () => {
    if (fs.existsSync(taskPath(cwd, id)))
      throw new Error("Task already created concurrently. Check task list.");
    writeTask(cwd, task);
  });
  if (sessionHost(cwd)) {
    try {
      select(cwd, id);
    } catch (error) {
      throw new Error(
        `Created ${id}, but session selection failed. Retry task select ${id} only. ${String(error)}`,
      );
    }
  }
  return task;
}

export type TaskAction =
  | { action: "list" }
  | { action: "context"; id?: string }
  | { action: "show"; id: string; history?: boolean }
  | { action: "select"; id: string }
  | { action: "unselect"; id: string }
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

export function runTaskAction(
  action: TaskAction,
  cwd = process.cwd(),
  expected?: string,
): string {
  assertTasksAllowed(cwd);
  if (action.action === "list") {
    const root = records.safePath(cwd, ".trellis/tasks");
    if (!fs.existsSync(root)) return "No tasks.";
    return (
      fs
        .readdirSync(root)
        .filter((name) => /\.md$/i.test(name))
        .sort()
        .map((name) => {
          try {
            const id = managedId(".trellis/tasks/" + name);
            if (!id) throw new Error("Invalid task ID.");
            const t = readTask(cwd, id);
            return `${t.id}\t${t.status}\t${t.title.replace(/\s+/g, " ")}`;
          } catch (error) {
            return `.trellis/tasks/${name}\tinvalid\t${String(error)}`;
          }
        })
        .join("\n") || "No tasks."
    );
  }
  if (action.action === "context") {
    const context = action.id
      ? explicitContext(cwd, sourceFor(action.id))
      : selectedState(cwd)?.context;
    return (
      context ??
      "No current task. If continuing existing work, ask which task to select; do not guess from history."
    );
  }
  if (action.action === "unselect")
    return planCommand(cwd, "unselect", sourceFor(action.id)).status;
  if (action.action === "select") {
    select(cwd, action.id);
    return `Current task: ${action.id}`;
  }
  if (action.action === "show") {
    const task = readTask(cwd, action.id);
    return renderTask(action.history ? task : { ...task, history: "" });
  }
  const receipt = checkReceipt(cwd, action.id);
  let fields: Record<string, string> | undefined;
  if (
    !expected &&
    receipt &&
    (action.action === "step-complete" || action.action === "step-fail") &&
    fs.existsSync(receipt)
  ) {
    const saved = JSON.parse(fs.readFileSync(receipt, "utf8"));
    if (saved.step === action.step) {
      if (
        typeof saved.revision !== "string" ||
        !/^[a-f0-9]{64}$/.test(saved.revision)
      )
        throw new Error(
          "Invalid starting revision. Inspect the task and verify results before using --base.",
        );
      expected = saved.revision;
      fields = saved.fields;
    }
  }
  const revision = expected ?? taskRevision(action.id, cwd);
  return withTaskLock(
    cwd,
    action.id,
    () => {
      const result = updateTask(cwd, action, revision);
      if (receipt && action.action === "step-start") {
        try {
          fs.mkdirSync(path.dirname(receipt), { recursive: true });
          const { task, data } = records.readTask(cwd, action.id);
          writeFileAtomic(
            receipt,
            JSON.stringify({
              step: action.step,
              revision: createHash("sha256").update(data).digest("hex"),
              fields: fieldDigests(task),
            }),
          );
        } catch {
          throw new Error(
            "Step started, but saving its session revision failed. Inspect the task before recording results with --base.",
          );
        }
      }
      return result;
    },
    revision,
    fields,
  );
}

// Session-local proof of the revision a long-running check actually started on.
function checkReceipt(cwd: string, id: string): string | undefined {
  const host = sessionHost(cwd);
  if (!host) return undefined;
  const key = createHash("sha256")
    .update(JSON.stringify([fs.realpathSync(cwd), host, sessionId(host), id]))
    .digest("hex");
  return safePath(cwd, `.trellis/.runtime/checks/${key}.json`);
}

function explicitContext(cwd: string, source: string): string | null {
  const id = managedId(source);
  if (!id) return previewPlan(planCommand(cwd, "inspect", source));
  const task = readTask(cwd, id);
  return task.status === "completed" ? null : records.formatContext(task, cwd);
}

export function selectedState(cwd: string): {
  binding: "bound" | "explicit-file";
  context: string;
  permission?: TaskRecord["permission"];
  references?: string[];
  source: string;
} | null {
  const host = sessionHost(cwd);
  if (!host || !fs.existsSync(records.safePath(cwd, ".trellis"))) return null;
  if (resolveProjectInstallation(cwd).kind === "t3-discussion") return null;
  const sel = planCommand(cwd, "selected");
  let source = sel.source;
  const explicit = process.env.MINI_TRELLIS_TASK_FILE;
  if (
    !source &&
    host === "antigravity" &&
    explicit &&
    path.isAbsolute(explicit) &&
    path.dirname(path.resolve(explicit)) ===
      path.resolve(cwd, ".trellis/tasks") &&
    explicit.endsWith(".md")
  )
    source = ".trellis/tasks/" + path.basename(explicit);
  if (!source) return null;
  const id = managedId(source);
  if (!id) return { context: previewPlan(sel), source, binding: "bound" };
  const task = readTask(cwd, id);
  return task.status === "completed"
    ? null
    : {
        context: records.formatContext(task, cwd),
        binding: sel.source ? "bound" : "explicit-file",
        references: task.references,
        permission: task.permission,
        source,
      };
}

function updateTask(
  cwd: string,
  action: Exclude<
    TaskAction,
    { action: "context" | "select" | "unselect" | "show" | "list" }
  >,
  revision: string,
): string {
  const task = readTask(cwd, action.id);
  if (task.status === "completed")
    throw new Error("A completed task cannot be changed.");
  if (action.action === "pause") task.status = "paused";
  else if (action.action === "resume") task.status = "active";
  else if (action.action === "set-permission") {
    if (!["inspect_only", "implement"].includes(action.permission))
      throw new Error("Invalid permission.");
    task.permission = action.permission;
  } else {
    if (task.status === "paused")
      throw new Error("Task paused. Wait for explicit permission to resume.");
    const { stale, blocked } = reviewSteps(task, cwd);
    if (stale.length && action.action === "complete")
      throw new Error(
        `Inputs changed or unavailable. Recheck steps ${stale.join(", ")} before completion.`,
      );
    if (
      "step" in action &&
      blocked.includes(action.step) &&
      action.action !== "step-pause"
    )
      throw new Error("Verify this step's dependencies first.");
    for (const number of stale) {
      const step = stepAt(task, number);
      note(
        task,
        `Recheck step ${number} after input or dependency change. Previous result: ${step.result}`,
      );
      step.status = "pending";
      step.result = "";
      delete step.digest;
    }
    if (action.action === "complete") {
      if (task.steps.some((step) => step.status !== "completed"))
        throw new Error("Every step needs a passing check before completion.");
      if (!action.result.trim())
        throw new Error("Record how the completion conditions were verified.");
      task.status = "completed";
      note(task, `Completion verification: ${action.result}`);
    } else {
      updateStep(task, action);
      if (action.action === "step-complete") {
        const step = stepAt(task, action.step);
        if (step.watch?.length)
          step.digest = records.digestInputs(cwd, step.watch);
      }
    }
  }
  writeTask(cwd, task, revision);
  if (task.status === "completed" && sessionHost(cwd)) {
    try {
      planCommand(cwd, "unselect", sourceFor(task.id));
    } catch (error) {
      throw new Error(
        `Task completed. Retry only task unselect ${task.id}. ${String(error)}`,
      );
    }
  }
  const recorded = `Task ${task.id}: ${action.action} recorded. Implementation: ${task.permission === "implement" ? "allowed" : "inspection only"}; status: ${task.status}.`;
  return action.action === "step-start"
    ? `${recorded} Check pending. If tools are unavailable, report it as unverified in plain text.`
    : recorded;
}

/** The caller updates affected business documents before recording an adopted decision. */
export function adoptTask(
  id: string,
  proposalText: string,
  reason: string,
  affected: number[],
  cwd = process.cwd(),
  expected?: string,
): string {
  assertTasksAllowed(cwd);
  if (!expected)
    throw new Error(
      "Missing base revision. Prepare a new proposal using task revision <id>.",
    );
  return withTaskLock(
    cwd,
    id,
    () => {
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
      if (
        proposal.steps.length < previous.steps.length ||
        previous.steps.some((step, i) => step.title !== proposal.steps[i].title)
      )
        throw new Error(
          "Keep all v1 step titles in order. Only append new steps.",
        );
      for (const number of affected) stepAt(proposal, number);
      const reset = new Set(affected);
      // Steps not declared affected must preserve their title/check; their current results come from the task.
      proposal.steps = proposal.steps.map((step, index) => {
        const old = previous.steps[index];
        if (step.depends?.some((n) => reset.has(n))) reset.add(index + 1);
        if (reset.has(index + 1))
          return {
            ...step,
            status: old?.status === "paused" ? "paused" : "pending",
            result: "",
            digest: undefined,
          };
        if (
          old?.title !== step.title ||
          old.check !== step.check ||
          JSON.stringify(old.depends) !== JSON.stringify(step.depends) ||
          JSON.stringify(old.watch) !== JSON.stringify(step.watch)
        )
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
      writeTask(cwd, proposal, expected);
      return `Task ${id}: adopted requirements saved; affected checks reset (${[...reset].join(", ")}). Implementation paused. Wait for explicit implementation permission.`;
    },
    expected,
  );
}

export function taskStartupContext(cwd = process.cwd()): string | null {
  try {
    return sessionHost(cwd)
      ? (selectedState(cwd)?.context ?? null)
      : records.startupContext(cwd) || null;
  } catch (error) {
    return `Task recovery failed: ${String(error)}. Stop affected work.`;
  }
}
