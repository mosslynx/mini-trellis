/* global require, module, process */
/* eslint-disable @typescript-eslint/no-require-imports -- Installed in projects with either ESM or CommonJS. */
/* Shared by the CLI and JavaScript hosts. Markdown is the only task state. */
const fs = require("node:fs");
const path = require("node:path");
const MARKER = "<!-- mini-trellis-task:1 -->";
const HISTORY = "\n## History\n";
const statuses = ["pending", "in_progress", "completed", "failed", "paused"];

function text(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function validate(task) {
  if (
    !task ||
    task.version !== 1 ||
    !/^[a-z0-9][a-z0-9-]*$/.test(task.id || "") ||
    !["active", "paused", "completed"].includes(task.status) ||
    !["inspect_only", "implement"].includes(task.permission) ||
    !["title", "goal", "scope", "createdAt", "updatedAt"].every((key) =>
      text(task[key]),
    ) ||
    !["references", "completion"].every(
      (key) =>
        Array.isArray(task[key]) &&
        task[key].length > 0 &&
        task[key].every(text),
    ) ||
    !Array.isArray(task.steps) ||
    !task.steps.length ||
    !task.steps.every(
      (step) =>
        step &&
        text(step.title) &&
        text(step.check) &&
        statuses.includes(step.status) &&
        typeof step.result === "string" &&
        (step.status !== "completed" || text(step.result)),
    ) ||
    task.steps.filter((step) => step.status === "in_progress").length > 1 ||
    (task.status === "completed" &&
      task.steps.some((step) => step.status !== "completed"))
  ) {
    throw new Error("Invalid task state. Fix the task file before continuing.");
  }
  return task;
}

function quote(value) {
  return String(value)
    .split("\n")
    .map((line) => "> " + line)
    .join("\n");
}
function section(name, value) {
  return `\n## ${name}\n\n${quote(value)}\n`;
}

function renderTask(task) {
  validate(task);
  let result = `${MARKER}\n\n# Task\n\n- ID: ${task.id}\n- Status: ${task.status}\n- Permission: ${task.permission}\n- Created: ${task.createdAt}\n- Updated: ${task.updatedAt}\n`;
  for (const [name, value] of [
    ["Title", task.title],
    ["Goal", task.goal],
    ["Scope", task.scope],
    ["References", task.references.join("\n")],
    ["Completion", task.completion.join("\n")],
  ]) {
    result += section(name, value);
  }
  result += "\n## Steps\n";
  task.steps.forEach((step, index) => {
    result += `\n### ${index + 1}\n\n- Status: ${step.status}\n`;
    for (const [name, value] of [
      ["Title", step.title],
      ["Check", step.check],
      ["Result", step.result],
    ]) {
      result += `\n#### ${name}\n\n${quote(value)}\n`;
    }
  });
  return result + HISTORY + (task.history || "");
}

function parseTask(input) {
  const normalized = input.replace(/\r\n/g, "\n");
  const boundary = normalized.indexOf(HISTORY);
  if (boundary < 0) throw new Error("Missing task History section.");
  const body = normalized.slice(0, boundary);
  if (!body.startsWith(MARKER + "\n"))
    throw new Error("Unsupported task format.");
  const sections = body.split("\n## ");
  const header = sections.shift();
  if (
    !/^<!-- mini-trellis-task:1 -->\n\n# Task\n\n(?:- (?:ID|Status|Permission|Created|Updated): [^\n]+\n?){5}$/.test(
      header,
    )
  ) {
    throw new Error("Unexpected task header. Preserve the task fields.");
  }
  const field = (source, name) => {
    const matches = [
      ...source.matchAll(new RegExp("^- " + name + ": (.+)$", "gm")),
    ];
    if (matches.length !== 1)
      throw new Error("Missing or duplicate field: " + name);
    return matches[0][1];
  };
  const unquote = (source) => {
    const lines = source.trimEnd().replace(/^\n+/, "").split("\n");
    if (lines.some((line) => line !== ">" && !line.startsWith("> ")))
      throw new Error("Task text must use Markdown blockquotes.");
    return lines.map((line) => (line === ">" ? "" : line.slice(2))).join("\n");
  };
  const named = (chunks, expected) => {
    const values = {};
    for (const chunk of chunks) {
      const end = chunk.indexOf("\n");
      const name = chunk.slice(0, end);
      if (!expected.includes(name) || name in values)
        throw new Error("Unexpected or duplicate section: " + name);
      values[name] = chunk.slice(end + 1);
    }
    if (Object.keys(values).length !== expected.length)
      throw new Error("Missing task sections.");
    return values;
  };
  const parts = named(sections, [
    "Title",
    "Goal",
    "Scope",
    "References",
    "Completion",
    "Steps",
  ]);
  if (parts.Steps.split("\n### ")[0].trim())
    throw new Error("Unexpected text before task steps.");
  const task = {
    version: 1,
    id: field(header, "ID"),
    status: field(header, "Status"),
    permission: field(header, "Permission"),
    createdAt: field(header, "Created"),
    updatedAt: field(header, "Updated"),
    title: unquote(parts.Title),
    goal: unquote(parts.Goal),
    scope: unquote(parts.Scope),
    references: unquote(parts.References).split("\n"),
    completion: unquote(parts.Completion).split("\n"),
    history: normalized.slice(boundary + HISTORY.length),
    steps: parts.Steps.split("\n### ")
      .slice(1)
      .map((source, index) => {
        const chunks = source.split("\n#### ");
        const first = chunks.shift();
        if (first.split("\n")[0] !== String(index + 1))
          throw new Error("Step numbers must be consecutive.");
        if (!/^\d+\n\n- Status: [^\n]+\n?$/.test(first))
          throw new Error("Unexpected step fields.");
        const fields = named(chunks, ["Title", "Check", "Result"]);
        return {
          status: field(first, "Status"),
          title: unquote(fields.Title),
          check: unquote(fields.Check),
          result: unquote(fields.Result),
        };
      }),
  };
  return validate(task);
}

function safePath(root, relative) {
  let current = path.resolve(root);
  for (const segment of relative.split("/")) {
    if (!segment || segment === "." || segment === "..")
      throw new Error("Invalid task path.");
    current = path.join(current, segment);
    try {
      if (fs.lstatSync(current).isSymbolicLink())
        throw new Error("Task paths must not be symbolic links.");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return current;
}

function selectedTask(root) {
  const pointer = safePath(root, ".trellis/.current-task");
  let id;
  try {
    id = fs.readFileSync(pointer, "utf8").trim();
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id))
    throw new Error(
      "Invalid selected task ID. Ask the user which task to continue.",
    );
  const task = parseTask(
    fs.readFileSync(safePath(root, `.trellis/tasks/${id}.md`), "utf8"),
  );
  if (task.id !== id)
    throw new Error("Selected task ID differs from the task file.");
  return task.status === "completed" ? null : task;
}

function compact(value, size) {
  const line = String(value).replace(/\s+/g, " ").trim();
  return line.length <= size ? line : line.slice(0, size - 1) + "…";
}

function formatContext(task) {
  const index = task.steps.findIndex((step) => step.status === "in_progress");
  const current =
    index >= 0
      ? index
      : task.steps.findIndex(
          (step) => !["completed", "paused"].includes(step.status),
        );
  const next = task.steps.findIndex(
    (step, i) => i > current && !["completed", "paused"].includes(step.status),
  );
  const lines = [
    `Current task: ${compact(task.title, 120)} (.trellis/tasks/${task.id}.md)`,
    `Status: ${task.status}; implementation: ${task.permission === "implement" ? "allowed" : "inspection only"}.`,
    ...(task.status === "paused"
      ? ["STOP: task paused. Wait for explicit permission to resume."]
      : []),
    `Goal: ${compact(task.goal, 200)}`,
    `Scope: ${compact(task.scope, 160)}`,
    `Current step: ${current >= 0 ? `${current + 1}. ${compact(task.steps[current].title, 120)}` : "no runnable step; check paused steps or completion conditions"}`,
    ...(current >= 0
      ? [
          `Check: ${compact(task.steps[current].check, 180)}`,
          ...(task.steps[current].result
            ? [`Last result: ${compact(task.steps[current].result, 140)}`]
            : []),
        ]
      : []),
    `Next step: ${next >= 0 ? `${next + 1}. ${compact(task.steps[next].title, 100)}` : "none"}`,
    ...(task.steps.some((step) => step.status === "paused")
      ? ["Some steps are paused; do not resume them without the user decision."]
      : []),
    `References: ${compact(task.references.join("; "), 200)}`,
    "Unadopted ideas stay in the conversation summary. Read only needed file sections; do not reload task history.",
  ];
  return lines.join("\n");
}

function startupContext(root) {
  try {
    const task = selectedTask(root);
    return task ? formatContext(task) : "";
  } catch (error) {
    return (
      "Task recovery failed: " +
      compact(error.message, 180) +
      " Stop affected work; do not recover permissions from history."
    );
  }
}

module.exports = {
  MARKER,
  parseTask,
  renderTask,
  validate,
  safePath,
  selectedTask,
  formatContext,
  startupContext,
};

// Python hosts invoke this only when a task pointer exists; all hosts use the same reader.
if (require.main === module)
  process.stdout.write(startupContext(process.argv[2] || process.cwd()));
