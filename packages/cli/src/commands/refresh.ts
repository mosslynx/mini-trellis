import { taskInventory } from "./task.js";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import chalk from "chalk";
import { AI_TOOLS, type AITool, type CliFlag } from "../types/ai-tools.js";
import {
  collectPlatformTemplates,
  getConfiguredPlatforms,
  resolvePlatformOptions,
} from "../configurators/index.js";
import {
  renderTemplateMap,
  type PlatformConfigureOptions,
} from "../configurators/shared.js";
import {
  mergeCodeBuddySettings,
  readCodeBuddySettingsIssue,
} from "../utils/codebuddy-settings.js";
import {
  openCodeSwitchFiles,
  cleanupOpenCodeEntryDirectory,
} from "../utils/opencode-version.js";
import {
  assertSafeManagedPath,
  ManagedAssetConflict,
} from "../utils/managed-path-safety.js";
import { needsTrellisMigration, RETIRED_SCRIPT_MODULES } from "./migrate.js";
import { collectTrellisScriptTemplates } from "../templates/extract.js";
import { PATHS } from "../constants/paths.js";
import { agentsMdContent } from "../templates/markdown/index.js";
import {
  collectT3DiscussionManagedTemplates,
  t3DiscussionAgentsBlock,
  t3DiscussionAgentsStarter,
} from "../templates/t3-discussion/index.js";
import {
  managedBlockRange,
  mergeJsonFile,
  mergeJsonValues,
  mergeManagedBlock,
  mergeManagedBlockFile,
} from "../utils/managed-merge.js";
import {
  hashContent,
  hashFile,
  updateManifestForTemplates,
  writeManifest,
  MANIFEST_PATH,
  type MiniTrellisManifest,
  type MiniTrellisProfile,
} from "../utils/managed-manifest.js";
import {
  resolveProjectInstallation,
  TRELLIS_BLOCK_END,
  TRELLIS_BLOCK_START,
  type ProjectInstallation,
} from "../utils/managed-paths.js";
import { writeFileAtomic } from "../utils/atomic-write.js";
import { readCursorHooksConfigIssue } from "../utils/cursor-hooks-config.js";
import {
  ANTIGRAVITY_HOOKS_PATH,
  mergeAntigravityHooks,
  writeAntigravityHooks,
} from "../utils/antigravity-hooks.js";
import {
  readZCodeConfigIssue,
  mergeZCodeConfig,
} from "../utils/zcode-config.js";

export type RefreshAction =
  | "add"
  | "update"
  | "merge"
  | "remove"
  | "unchanged"
  | "conflict";

export interface RefreshItem {
  path: string;
  action: RefreshAction;
  detail: string;
  canOverwrite?: boolean;
}

export interface RefreshOptions extends Partial<Record<CliFlag, boolean>> {
  cwd?: string;
  dryRun?: boolean;
  json?: boolean;
  opencodeVersion?: string;
}

export interface RefreshReport {
  ok: boolean;
  profile?: MiniTrellisProfile;
  platforms: AITool[];
  items: RefreshItem[];
  tasks?: ReturnType<typeof taskInventory> & {
    installedFormats: string[] | null;
    targetFormats: string[];
  };
  opencodeVersion?: "1" | "2";
}

const JSON_PATHS = new Set([
  ".claude/settings.json",
  ".codex/hooks.json",
  ".cursor/hooks.json",
  ".pi/settings.json",
  ".codebuddy/settings.json",
  ".zcode/config.json",
  ".opencode/package.json",
  ANTIGRAVITY_HOOKS_PATH,
]);

function executableFor(relative: string): boolean {
  return relative.endsWith(".py") || relative.endsWith(".sh");
}

function renderedJsonMerge(
  relative: string,
  filePath: string,
  content: string,
  manifest: MiniTrellisManifest,
): "merge" | "unchanged" | "conflict" {
  if (!fs.existsSync(filePath)) return "merge";
  try {
    const current = fs.readFileSync(filePath, "utf8");
    if (relative === ANTIGRAVITY_HOOKS_PATH)
      return mergeAntigravityHooks(current, content, manifest) === current
        ? "unchanged"
        : "merge";
    const existing = JSON.parse(current) as unknown;
    const desired = JSON.parse(content) as unknown;
    const merge =
      relative === ".codebuddy/settings.json"
        ? mergeCodeBuddySettings
        : relative === ".zcode/config.json"
          ? mergeZCodeConfig
          : mergeJsonValues;
    const merged = `${JSON.stringify(merge(existing, desired), null, 2)}\n`;
    return merged === current ? "unchanged" : "merge";
  } catch {
    return "conflict";
  }
}

function addPlatformTemplates(
  target: Map<string, string>,
  platforms: AITool[],
  options: PlatformConfigureOptions,
): void {
  for (const platform of platforms) {
    const templates = collectPlatformTemplates(platform, options);
    if (!templates) continue;
    for (const [relative, content] of renderTemplateMap(templates)) {
      target.set(relative, content);
    }
  }
}

function planManagedFileItem(
  filePath: string,
  relative: string,
  content: string,
  manifest: MiniTrellisManifest,
): RefreshItem {
  const actual = hashFile(filePath);
  if (actual === hashContent(content)) {
    return { path: relative, action: "unchanged", detail: "already current" };
  }
  if (actual && manifest.files[relative] === actual) {
    return {
      path: relative,
      action: "update",
      detail: "managed file changed in the new template",
    };
  }
  return {
    path: relative,
    action: "conflict",
    detail:
      actual === null
        ? "could not read the existing file"
        : "content differs from the new template; overwrite confirmation required",
    canOverwrite: actual !== null,
  };
}

function explicitRefreshPlatforms(
  options: Partial<Record<CliFlag, boolean>>,
): AITool[] {
  return (Object.keys(AI_TOOLS) as AITool[]).filter(
    (platform) => options[AI_TOOLS[platform].cliFlag],
  );
}

function isLegacyInstallation(installation: ProjectInstallation): boolean {
  if (installation.kind === "legacy") return true;
  if (
    installation.kind === "t3-discussion" ||
    installation.kind === "corrupt"
  ) {
    return false;
  }
  return needsTrellisMigration(
    installation.root,
    installation.agentsBlock,
    false,
    { ignoreRetiredModules: true },
  );
}

function selectRefreshPlatforms(
  installation: ProjectInstallation,
  options: Partial<Record<CliFlag, boolean>>,
): AITool[] {
  const selected = explicitRefreshPlatforms(options);
  if (
    installation.kind === "t3-discussion" ||
    installation.kind === "corrupt" ||
    isLegacyInstallation(installation)
  ) {
    return selected;
  }
  return selected.length > 0
    ? selected
    : [...getConfiguredPlatforms(installation.root)];
}

export function resolveRefreshPlatforms(
  cwd: string,
  options: Partial<Record<CliFlag, boolean>>,
): AITool[] {
  return selectRefreshPlatforms(resolveProjectInstallation(cwd), options);
}

function buildT3DiscussionRefreshPlan(
  cwd: string,
  manifest: MiniTrellisManifest,
): RefreshReport {
  const templates = collectT3DiscussionManagedTemplates();
  const root = fs.realpathSync(cwd);
  for (const relative of [...templates.keys(), "AGENTS.md", MANIFEST_PATH]) {
    try {
      assertSafeManagedPath(root, relative, { followLeaf: true });
    } catch (error) {
      return {
        ok: false,
        profile: "t3-discussion",
        platforms: [],
        items: [
          {
            path: relative,
            action: "conflict",
            detail: error instanceof Error ? error.message : String(error),
          },
        ],
      };
    }
  }

  const items: RefreshItem[] = [];
  for (const [relative, content] of templates) {
    const filePath = path.join(cwd, ...relative.split("/"));
    if (!fs.existsSync(filePath)) {
      items.push({
        path: relative,
        action: "add",
        detail: "missing managed asset",
      });
      continue;
    }
    items.push(planManagedFileItem(filePath, relative, content, manifest));
  }

  const agentsPath = path.join(cwd, "AGENTS.md");
  if (!fs.existsSync(agentsPath)) {
    items.push({
      path: "AGENTS.md",
      action: "add",
      detail: "missing AGENTS.md starter",
    });
  } else {
    const existingAgents = fs.readFileSync(agentsPath, "utf8");
    try {
      const range = managedBlockRange(
        existingAgents,
        TRELLIS_BLOCK_START,
        TRELLIS_BLOCK_END,
      );
      if (range) {
        const mergedAgents = mergeManagedBlock(
          existingAgents,
          t3DiscussionAgentsBlock,
          TRELLIS_BLOCK_START,
          TRELLIS_BLOCK_END,
        );
        items.push({
          path: "AGENTS.md",
          action: mergedAgents === existingAgents ? "unchanged" : "merge",
          detail: "update only the mini-trellis managed block",
        });
      } else {
        items.push({
          path: "AGENTS.md",
          action: "unchanged",
          detail: "no managed block present; preserved",
        });
      }
    } catch (error) {
      if (!(error instanceof ManagedAssetConflict)) throw error;
      items.push({
        path: "AGENTS.md",
        action: "conflict",
        detail: error.message,
      });
    }
  }

  return {
    ok: items.every((item) => item.action !== "conflict"),
    profile: "t3-discussion",
    platforms: [],
    items,
  };
}

export function buildRefreshPlan(
  cwd: string,
  platforms: AITool[],
  options: {
    opencodeVersion?: unknown;
    installation?: ProjectInstallation;
  } = {},
): RefreshReport {
  let installation: ProjectInstallation;
  try {
    installation = options.installation ?? resolveProjectInstallation(cwd);
  } catch (error) {
    if (!(error instanceof ManagedAssetConflict)) throw error;
    return {
      ok: false,
      platforms,
      items: [
        {
          path: error.relativePath,
          action: "conflict",
          detail: error.message,
        },
      ],
    };
  }
  const projectRoot = installation.root;
  if (installation.kind === "corrupt") {
    return {
      ok: false,
      platforms: [],
      items: [
        {
          path: MANIFEST_PATH,
          action: "conflict",
          detail: installation.detail,
        },
      ],
    };
  }
  if (isLegacyInstallation(installation)) {
    return {
      ok: false,
      platforms: [],
      items: [
        {
          path: "AGENTS.md",
          action: "conflict",
          detail:
            "Trellis workflow detected; run mini-trellis migrate --dry-run before refreshing",
        },
      ],
    };
  }
  if (installation.kind === "t3-discussion") {
    if (platforms.length > 0) {
      return {
        ok: false,
        profile: "t3-discussion",
        platforms,
        items: [
          {
            path: MANIFEST_PATH,
            action: "conflict",
            detail:
              "Project uses the hookless t3-discussion profile; run mini-trellis refresh without host flags",
          },
        ],
      };
    }
    return buildT3DiscussionRefreshPlan(
      projectRoot,
      installation.manifest ?? {
        version: 1,
        profile: "t3-discussion",
        files: {},
      },
    );
  }
  let context: PlatformConfigureOptions;
  try {
    context = resolvePlatformOptions(projectRoot, platforms, options);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      platforms,
      items: [
        {
          path:
            error instanceof ManagedAssetConflict
              ? error.relativePath
              : detail.startsWith(".codebuddy/settings.json")
                ? ".codebuddy/settings.json"
                : ".opencode",
          action: "conflict",
          detail,
        },
      ],
    };
  }
  const templates = collectTrellisScriptTemplates();
  addPlatformTemplates(templates, platforms, context);
  const root = fs.realpathSync(projectRoot);
  for (const relative of [
    ...templates.keys(),
    "AGENTS.md",
    MANIFEST_PATH,
    ...RETIRED_SCRIPT_MODULES.map((name) => `${PATHS.SCRIPTS}/common/${name}`),
  ]) {
    try {
      assertSafeManagedPath(root, relative, { followLeaf: true });
    } catch (error) {
      return {
        ok: false,
        platforms,
        items: [
          {
            path: relative,
            action: "conflict",
            detail: error instanceof Error ? error.message : String(error),
          },
        ],
      };
    }
  }
  const manifest =
    installation.kind === "classic" && installation.manifest
      ? installation.manifest
      : { version: 1, files: {} };
  const items: RefreshItem[] = [];

  for (const [relative, content] of templates) {
    const filePath = path.join(projectRoot, ...relative.split("/"));
    if (!fs.existsSync(filePath)) {
      items.push({
        path: relative,
        action: "add",
        detail: "missing managed asset",
      });
      continue;
    }
    if (JSON_PATHS.has(relative)) {
      if (relative === ".cursor/hooks.json") {
        const issue = readCursorHooksConfigIssue(filePath);
        if (issue) {
          items.push({ path: relative, action: "conflict", detail: issue });
          continue;
        }
      }
      if (relative === ".codebuddy/settings.json") {
        const issue = readCodeBuddySettingsIssue(filePath);
        if (issue) {
          items.push({ path: relative, action: "conflict", detail: issue });
          continue;
        }
      }
      if (relative === ".zcode/config.json") {
        const issue = readZCodeConfigIssue(filePath);
        if (issue) {
          items.push({ path: relative, action: "conflict", detail: issue });
          continue;
        }
      }
      const action = renderedJsonMerge(relative, filePath, content, manifest);
      items.push({
        path: relative,
        action,
        detail:
          action === "conflict"
            ? "existing file is not valid JSON"
            : "merge mini-trellis entries",
      });
      continue;
    }
    items.push(planManagedFileItem(filePath, relative, content, manifest));
  }

  if (context.opencodeVersion) {
    for (const relative of openCodeSwitchFiles(
      projectRoot,
      context.opencodeVersion,
      renderTemplateMap(
        collectPlatformTemplates("opencode", context) ?? new Map(),
      ),
    )) {
      items.push({
        path: relative,
        action: "remove",
        detail: `retire managed entry when switching to OpenCode V${context.opencodeVersion}`,
      });
    }
  }

  for (const name of RETIRED_SCRIPT_MODULES) {
    const relative = `${PATHS.SCRIPTS}/common/${name}`;
    if (fs.existsSync(path.join(projectRoot, relative))) {
      items.push({
        path: relative,
        action: "remove",
        detail: "retired task-engine module",
      });
    }
  }

  const agentsPath = path.join(projectRoot, "AGENTS.md");
  const existingAgents = fs.existsSync(agentsPath)
    ? fs.readFileSync(agentsPath, "utf8")
    : "";
  try {
    const mergedAgents = mergeManagedBlock(
      existingAgents,
      agentsMdContent,
      TRELLIS_BLOCK_START,
      TRELLIS_BLOCK_END,
    );
    items.push({
      path: "AGENTS.md",
      action: mergedAgents === existingAgents ? "unchanged" : "merge",
      detail: "update only the mini-trellis managed block",
    });
  } catch (error) {
    if (!(error instanceof ManagedAssetConflict)) throw error;
    items.push({
      path: "AGENTS.md",
      action: "conflict",
      detail: error.message,
    });
  }

  return {
    tasks: {
      ...taskInventory(projectRoot, undefined, installation),
      installedFormats: manifest.taskFormats ?? null,
      targetFormats: ["task-v1", "markdown-plan"],
    },
    ok: items.every((item) => item.action !== "conflict"),
    platforms,
    items,
    ...(context.opencodeVersion
      ? { opencodeVersion: context.opencodeVersion }
      : {}),
  };
}

// Keep task originals and runtime bindings out of both the write set and rollback.
function applyRefresh(
  cwd: string,
  report: RefreshReport,
  existingManifest?: MiniTrellisManifest,
): void {
  const paths = [
    ...report.items.filter((i) => i.action !== "unchanged").map((i) => i.path),
    MANIFEST_PATH,
  ];
  const before = paths.map((relative) => {
    const file = assertSafeManagedPath(fs.realpathSync(cwd), relative, {
      followLeaf: true,
    });
    return {
      file,
      original: fs.existsSync(file)
        ? { data: fs.readFileSync(file), mode: fs.statSync(file).mode }
        : null,
    };
  });
  try {
    writeRefresh(cwd, report, existingManifest);
  } catch (error) {
    const failures: unknown[] = [];
    for (const { file, original } of before.reverse()) {
      try {
        if (!original) fs.rmSync(file, { force: true });
        else if (
          !fs.existsSync(file) ||
          !fs.readFileSync(file).equals(original.data) ||
          fs.statSync(file).mode !== original.mode
        ) {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          writeFileAtomic(file, original.data);
          fs.chmodSync(file, original.mode);
        }
      } catch (restoreError) {
        failures.push(restoreError);
      }
    }
    if (failures.length)
      throw new AggregateError(
        [error, ...failures],
        "Refresh failed and rollback was incomplete. Inspect managed files before retrying.",
      );
    throw error;
  }
}

function writeRefresh(
  cwd: string,
  report: RefreshReport,
  existingManifest?: MiniTrellisManifest,
): void {
  if (report.profile === "t3-discussion") {
    const templates = collectT3DiscussionManagedTemplates();
    const written = new Set<string>();
    for (const item of report.items) {
      const filePath = path.join(cwd, ...item.path.split("/"));
      if (item.path === "AGENTS.md") {
        if (item.action === "add") {
          writeFileAtomic(filePath, t3DiscussionAgentsStarter);
        } else if (item.action === "merge") {
          const existing = fs.readFileSync(filePath, "utf8");
          const merged = mergeManagedBlock(
            existing,
            t3DiscussionAgentsBlock,
            TRELLIS_BLOCK_START,
            TRELLIS_BLOCK_END,
          );
          if (merged !== existing) writeFileAtomic(filePath, merged);
        }
        continue;
      }
      const content = templates.get(item.path);
      if (!content || item.action === "unchanged" || item.action === "conflict")
        continue;
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      writeFileAtomic(filePath, content);
      written.add(item.path);
    }
    const manifest: MiniTrellisManifest = {
      version: 1,
      profile: "t3-discussion",
      files: { ...(existingManifest?.files ?? {}) },
    };
    for (const relative of written) {
      const content = templates.get(relative);
      if (!content) continue;
      const actual = hashFile(path.join(cwd, ...relative.split("/")));
      if (actual === hashContent(content)) manifest.files[relative] = actual;
    }
    writeManifest(cwd, manifest);
    return;
  }

  const templates = collectTrellisScriptTemplates();
  addPlatformTemplates(templates, report.platforms, {
    opencodeVersion: report.opencodeVersion,
  });
  const workingManifest: MiniTrellisManifest | undefined = existingManifest
    ? { ...existingManifest, files: { ...existingManifest.files } }
    : undefined;
  for (const item of report.items) {
    const filePath = path.join(cwd, ...item.path.split("/"));
    const content = templates.get(item.path);
    if (item.path === "AGENTS.md") {
      mergeManagedBlockFile(
        filePath,
        agentsMdContent,
        TRELLIS_BLOCK_START,
        TRELLIS_BLOCK_END,
      );
      continue;
    }
    if (item.action === "remove") {
      fs.rmSync(filePath, { force: true });
      cleanupOpenCodeEntryDirectory(cwd, item.path);
      continue;
    }
    if (!content || item.action === "unchanged" || item.action === "conflict")
      continue;
    if (item.path === ANTIGRAVITY_HOOKS_PATH) {
      writeAntigravityHooks(filePath, content, workingManifest);
      continue;
    }
    if (JSON_PATHS.has(item.path)) {
      mergeJsonFile(
        filePath,
        content,
        item.path === ".codebuddy/settings.json"
          ? mergeCodeBuddySettings
          : item.path === ".zcode/config.json"
            ? mergeZCodeConfig
            : undefined,
      );
      continue;
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileAtomic(filePath, content);
    if (executableFor(item.path)) fs.chmodSync(filePath, 0o755);
  }
  updateManifestForTemplates(
    cwd,
    templates,
    report.items
      .filter((item) => item.action === "remove")
      .map((item) => item.path),
    workingManifest,
  );
}

function finishRefresh(
  cwd: string,
  report: RefreshReport,
  options: RefreshOptions,
  existingManifest?: MiniTrellisManifest,
): RefreshReport {
  if (!options.dryRun && report.ok) applyRefresh(cwd, report, existingManifest);

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(chalk.bold("mini-trellis refresh\n"));
    if (report.tasks) {
      const t = report.tasks;
      console.log(
        `Tasks: ${t.managed} readable v1, ${t.plans} plan candidates. Formats: ${t.installedFormats?.join(", ") ?? "unknown"} -> ${t.targetFormats.join(", ")}.`,
      );
      if (t.legacy)
        console.log(
          `Legacy selection ${t.legacy} needs confirmation. Use task select ${t.legacy} in the intended session.`,
        );
      for (const issue of t.issues)
        console.warn("Incomplete task inventory: " + issue);
    }
    if (report.profile === "t3-discussion") {
      console.log("Profile: t3-discussion");
    } else if (report.platforms.length === 0) {
      console.log(chalk.yellow("No configured platforms found."));
    }
    for (const item of report.items) {
      const symbol =
        item.action === "unchanged"
          ? "="
          : item.action === "conflict"
            ? "!"
            : item.action === "add"
              ? "+"
              : item.action === "remove"
                ? "-"
                : "~";
      const color =
        item.action === "conflict"
          ? chalk.yellow
          : item.action === "unchanged"
            ? chalk.gray
            : chalk.green;
      console.log(`${color(symbol)} ${item.path} — ${item.detail}`);
    }
    console.log();
    if (options.dryRun) console.log(chalk.gray("Dry run: no files changed."));
    else if (report.ok) console.log(chalk.green("Refresh complete."));
    else console.log(chalk.yellow("Refresh not applied; no files changed."));
  }
  return report;
}

function planRefreshForOptions(
  cwd: string,
  options: RefreshOptions,
): {
  root: string;
  report: RefreshReport;
  manifest?: MiniTrellisManifest;
} {
  const explicit = explicitRefreshPlatforms(options);
  let installation: ProjectInstallation;
  try {
    installation = resolveProjectInstallation(cwd);
  } catch (error) {
    if (!(error instanceof ManagedAssetConflict)) throw error;
    return {
      root: cwd,
      report: {
        ok: false,
        platforms: explicit,
        items: [
          {
            path: error.relativePath,
            action: "conflict",
            detail: error.message,
          },
        ],
      },
    };
  }
  const platforms = selectRefreshPlatforms(installation, options);
  const manifest =
    installation.kind === "t3-discussion" || installation.kind === "classic"
      ? installation.manifest
      : undefined;
  return {
    root: installation.root,
    manifest,
    report: buildRefreshPlan(installation.root, platforms, {
      ...options,
      installation,
    }),
  };
}

/** Non-interactive refresh, also used by integrations and previews. */
export function runRefresh(options: RefreshOptions = {}): RefreshReport {
  const cwd = options.cwd ?? process.cwd();
  const { root, report, manifest } = planRefreshForOptions(cwd, options);
  return finishRefresh(root, report, options, manifest);
}

function confirmOverwrite(): Promise<boolean> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) => {
    rl.once("close", () => resolve(false));
    rl.once("SIGINT", () => rl.close());
    rl.question(
      "Overwrite these files with the new templates? [y/N] ",
      (answer) => {
        resolve(/^y$/i.test(answer.trim()));
        rl.close();
      },
    );
  });
}

/** One confirmation for content conflicts, shared by manual and upgrade refresh. */
export async function refresh(
  options: RefreshOptions = {},
): Promise<RefreshReport> {
  const cwd = options.cwd ?? process.cwd();
  const { root, report, manifest } = planRefreshForOptions(cwd, options);
  const conflicts = report.items.filter((item) => item.action === "conflict");
  if (
    !options.dryRun &&
    !options.json &&
    conflicts.length > 0 &&
    conflicts.every((item) => item.canOverwrite) &&
    process.stdin.isTTY &&
    process.stdout.isTTY
  ) {
    console.log("The following files will be replaced with the new templates:");
    for (const item of conflicts) console.log(`  ${item.path}`);
    if (await confirmOverwrite()) {
      for (const item of conflicts) {
        item.action = "update";
        item.detail = "replace with the new template (confirmed)";
      }
      report.ok = true;
    }
  }
  return finishRefresh(root, report, options, manifest);
}
