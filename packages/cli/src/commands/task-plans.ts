import path from "node:path";
import fs from "node:fs";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getPythonCommandForPlatform } from "../configurators/shared.js";

const helper = fileURLToPath(
  new URL("../templates/trellis/scripts/task_record.py", import.meta.url),
);
export interface PlanResult {
  root: string;
  status: string;
  source?: string;
  excerpt?: string;
  excerpt_omitted?: boolean;
  detail?: string;
}
export interface PlanPage extends PlanResult {
  candidates: { source: string; first_line: string }[];
  issues: { source: string; status: string; detail?: string }[];
  next_offset?: number;
}
const sessionKeys = {
  codex: "CODEX_THREAD_ID",
  claude: "CLAUDE_CODE_SESSION_ID",
  antigravity: "ANTIGRAVITY_CONVERSATION_ID",
} as const;
type SessionHost = keyof typeof sessionKeys;

export function sessionId(host: SessionHost): string | undefined {
  return process.env[sessionKeys[host]];
}

export function sessionHost(cwd = process.cwd()): SessionHost | undefined {
  const hosts = (Object.keys(sessionKeys) as SessionHost[]).filter(sessionId);
  if (hosts.length !== 1) return undefined;
  const host = hosts[0];
  const project =
    host === "antigravity"
      ? undefined
      : process.env[
          host === "codex" ? "CODEX_PROJECT_DIR" : "CLAUDE_PROJECT_DIR"
        ];
  if (project) {
    try {
      if (fs.realpathSync(project) !== fs.realpathSync(cwd)) return undefined;
    } catch {
      return undefined;
    }
  }
  return /^[a-zA-Z0-9_-]{1,128}$/.test(sessionId(host) ?? "")
    ? host
    : undefined;
}

export function planCommand(
  cwd: string,
  operation: "list",
  source: undefined,
  offset: number,
): PlanPage;
export function planCommand(
  cwd: string,
  operation: "inspect" | "select" | "selected" | "unselect",
  source?: string,
): PlanResult;
export function planCommand(
  cwd: string,
  operation: string,
  source?: string,
  offset = 0,
): PlanResult {
  if (!fs.lstatSync(path.join(cwd, ".trellis")).isDirectory())
    throw new Error("Invalid project root.");
  const args = ["-B", "-X", "utf8", helper, operation];
  if (operation === "list") args.push("--offset", String(offset));
  else if (operation !== "inspect") {
    const host = sessionHost(cwd);
    if (!host)
      throw new Error(
        "No unambiguous host session. Use task context <id-or-path>.",
      );
    args.push("--host", host);
  }
  if (source) args.push("--source", source);
  const python =
    process.env.TRELLIS_PYTHON_CMD?.trim() ?? getPythonCommandForPlatform();
  const launch = (cmd: string): SpawnSyncReturns<string> =>
    spawnSync(
      cmd === "py -3" ? "py" : cmd,
      cmd === "py -3" ? ["-3", ...args] : args,
      { cwd, encoding: "utf8", timeout: 35000, windowsHide: true },
    );
  let result = launch(python);
  if (
    !process.env.TRELLIS_PYTHON_CMD &&
    (result.error as NodeJS.ErrnoException)?.code === "ENOENT"
  ) {
    result = launch(process.platform === "win32" ? "py -3" : "python");
  }
  if (result.error) throw result.error;
  if (!result.stdout)
    throw new Error(result.stderr.trim() || "Plan helper unavailable.");
  const value = JSON.parse(result.stdout) as PlanResult;
  if (
    result.status !== 0 ||
    value.status === "missing" ||
    fs.realpathSync(value.root) !== fs.realpathSync(cwd)
  )
    throw new Error(
      `${value.source ?? source ?? "Plan"}: ${value.detail ?? value.status}`,
    );
  return value;
}

export function previewPlan(value: PlanResult): string {
  return [
    `Selected plan: ${value.source} (read-only, no implementation permission).`,
    value.excerpt,
    value.excerpt_omitted
      ? "STOP: open the original for complete conditions."
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function managedId(source: string): string | undefined {
  if (!/^\.trellis\/tasks(?:\/|$)/i.test(source)) return undefined;
  const match = /^\.trellis\/tasks\/([a-z0-9][a-z0-9-]*)\.md$/.exec(source);
  if (!match) throw new Error(`Invalid managed task path: ${source}`);
  return match[1];
}
