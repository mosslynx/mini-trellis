import { checkKnowledge } from "mini-trellis-core/mem";
import { taskInventory, selectedState, safePath } from "./task.js";
import { sessionHost } from "./task-plans.js";
import fs from "node:fs";
import path from "node:path";
import chalk from "chalk";
import {
  T3_DISCUSSION_DOCS_DIRS,
  readGitHead,
} from "../configurators/t3-discussion.js";
import { T3_SPEC_SYNC_SKILL_PATH } from "../templates/t3-discussion/index.js";
import {
  isT3DiscussionProfile,
  MANIFEST_PATH,
  type MiniTrellisManifest,
  type MiniTrellisProfile,
} from "../utils/managed-manifest.js";
import { ManagedAssetConflict } from "../utils/managed-path-safety.js";
import {
  resolveProjectInstallation,
  resolveSafeProjectRoot,
  type AgentsBlockState,
  type ProjectInstallation,
} from "../utils/managed-paths.js";
import { readKiroHooksIssue } from "../utils/kiro-hooks.js";
import {
  ANTIGRAVITY_HOOKS_PATH,
  ANTIGRAVITY_SESSION_HOOK,
  readAntigravityRegistration,
} from "../utils/antigravity-hooks.js";
import { AI_TOOLS, type AITool } from "../types/ai-tools.js";
import {
  getConfiguredPlatforms,
  collectPlatformTemplates,
} from "../configurators/index.js";
import { needsTrellisMigration } from "./migrate.js";
import { readCursorHooksConfigIssue } from "../utils/cursor-hooks-config.js";
import { readCodeBuddySettingsIssue } from "../utils/codebuddy-settings.js";
import {
  readZCodeConfigIssue,
  zcodeHookReferencesPaths,
  findZCodeSkillConflict,
} from "../utils/zcode-config.js";
import {
  detectOpenCodeVersion,
  installedOpenCodeVersions,
  OPENCODE_ENTRIES,
} from "../utils/opencode-version.js";

export type DoctorLevel = "ok" | "warn" | "error" | "unknown";

export interface DoctorCheck {
  level: DoctorLevel;
  name: string;
  detail: string;
  hint?: string;
  runtime?: {
    at: string;
    status: string;
    chars: number;
    source?: string;
    lastInjection?: { at: string; chars: number };
  };
}

export interface DoctorReport {
  ok: boolean;
  profile?: MiniTrellisProfile;
  checks: DoctorCheck[];
  platforms: AITool[];
}

interface RuntimeStatus {
  schema?: number;
  platform?: string;
  last_hook_at: string;
  last_status: string;
  last_output_chars: number;
  last_error_category?: string;
  last_source?: string;
  last_injection_at?: string;
  last_injection_chars?: number;
}

function observedHook(platform: AITool, event: RuntimeStatus): DoctorCheck {
  const at = event.last_hook_at;
  const chars = event.last_output_chars;
  const status = event.last_status;
  const source =
    typeof event.last_source === "string" ? event.last_source : undefined;
  const delivered = status === "ok" && chars > 0;
  const lastInjection = delivered
    ? { at, chars }
    : typeof event.last_injection_at === "string" &&
        Number.isFinite(Date.parse(event.last_injection_at)) &&
        typeof event.last_injection_chars === "number" &&
        Number.isSafeInteger(event.last_injection_chars) &&
        event.last_injection_chars > 0
      ? { at: event.last_injection_at, chars: event.last_injection_chars }
      : undefined;
  const ok = status === "ok" || status === "deduped";
  const details = [
    `hook ${status}${source ? " (" + source + ")" : ""} at ${at}, emitted ${chars} chars.`,
  ];
  if (!delivered && lastInjection)
    details.push(
      `Last injection: ${lastInjection.chars} chars at ${lastInjection.at}.`,
    );
  if (!ok && event.last_error_category)
    details.push(`Error: ${event.last_error_category}.`);
  if (ok) details.push("Confirm model delivery in the client.");
  return {
    name: `${platform}-runtime`,
    level: ok ? "ok" : "warn",
    detail: details.join(" "),
    runtime: { at, chars, status, source, lastInjection },
    ...(!ok && {
      hint: `Check the host hook log and run mini-trellis refresh --${AI_TOOLS[platform].cliFlag} --dry-run before retrying.`,
    }),
  };
}

interface RecordingStatus {
  schema: number;
  last_write_at: string;
  last_status: "ok" | "error";
  last_exit_code: number;
}

function recordingCheck(cwd: string): DoctorCheck {
  const name = "recording-runtime";
  const file = path.join(cwd, ".trellis/.runtime/writes/latest.json");
  if (!fs.existsSync(file)) {
    return {
      name,
      level: "unknown",
      detail: "no add_session.py outcome observed",
    };
  }
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8")) as RecordingStatus;
    if (
      value?.schema !== 1 ||
      typeof value.last_write_at !== "string" ||
      !Number.isFinite(Date.parse(value.last_write_at)) ||
      !Number.isInteger(value.last_exit_code) ||
      value.last_exit_code < 0 ||
      !["ok", "error"].includes(value.last_status) ||
      (value.last_status === "ok") !== (value.last_exit_code === 0)
    )
      throw new Error("invalid metadata");
    return {
      name,
      level: value.last_status === "ok" ? "ok" : "warn",
      detail:
        `last add_session.py ${value.last_status} at ${value.last_write_at}; exit ${value.last_exit_code}` +
        (value.last_status === "error"
          ? "; recording-failed (a partial checkpoint may exist; inspect the command error before retrying)"
          : " (does not verify direct spec/research edits)"),
    };
  } catch {
    return {
      name,
      level: "warn",
      detail: "recording metadata is unreadable or invalid; outcome unknown",
    };
  }
}

const PLATFORM_CHECKS: Record<AITool, string[]> = {
  antigravity: [
    ANTIGRAVITY_HOOKS_PATH,
    ANTIGRAVITY_SESSION_HOOK,
    ".agents/skills/mini-trellis-remember/SKILL.md",
    ".agents/skills/mini-trellis-session-insight/SKILL.md",
    ".agents/skills/mini-trellis-update-spec/SKILL.md",
  ],
  "claude-code": [".claude/hooks/session-start.py", ".claude/settings.json"],
  codex: [".codex/hooks/session-start.py", ".codex/hooks.json"],
  opencode: [".opencode/plugins/session-start.js"],
  pi: [".pi/extensions/mini-trellis/index.ts", ".pi/settings.json"],
  omp: [
    ".omp/extensions/mini-trellis/index.ts",
    ".omp/prompts/mini-trellis-remember.md",
    ".omp/skills/mini-trellis-session-insight/SKILL.md",
    ".omp/skills/mini-trellis-update-spec/SKILL.md",
  ],
  dsh: [
    ".dsh/skills/mini-trellis-session-insight/SKILL.md",
    ".dsh/skills/mini-trellis-remember/SKILL.md",
  ],
  cursor: [".cursor/hooks/session-start.py", ".cursor/hooks.json"],
  codebuddy: [
    ".codebuddy/hooks/session-start.py",
    ".codebuddy/settings.json",
    ".codebuddy/commands/mini-trellis/remember.md",
    ".codebuddy/skills/mini-trellis-remember/SKILL.md",
  ],
  kiro: [
    ".kiro/hooks/mini-trellis.json",
    ".kiro/hooks/session-start.py",
    ".kiro/skills/mini-trellis-remember/SKILL.md",
    ".kiro/skills/mini-trellis-update-spec/SKILL.md",
    ".kiro/skills/mini-trellis-session-insight/SKILL.md",
  ],
  zcode: [
    ".zcode/config.json",
    ".zcode/hooks/session-start.py",
    ".agents/skills/mini-trellis-remember/SKILL.md",
    ".agents/skills/mini-trellis-session-insight/SKILL.md",
    ".agents/skills/mini-trellis-update-spec/SKILL.md",
  ],
};

const TRIGGER_MARKERS: Record<AITool, [string, string]> = {
  antigravity: [ANTIGRAVITY_SESSION_HOOK, "injectSteps"],
  "claude-code": [".claude/hooks/session-start.py", "additional_context"],
  codex: [".codex/hooks/session-start.py", "additional_context"],
  opencode: [".opencode/plugins/session-start.js", "messages.transform"],
  pi: [".pi/extensions/mini-trellis/index.ts", "before_agent_start"],
  omp: [".omp/extensions/mini-trellis/index.ts", "before_agent_start"],
  dsh: [
    ".dsh/skills/mini-trellis-session-insight/SKILL.md",
    "no project SessionStart",
  ],
  cursor: [".cursor/hooks/session-start.py", "additional_context"],
  codebuddy: [".codebuddy/hooks/session-start.py", "additionalContext"],
  zcode: [".zcode/hooks/session-start.py", "additionalContext"],
  kiro: [".kiro/hooks/session-start.py", "print(context_text"],
};

export function readHookStatus(
  cwd: string,
  platform: AITool,
): RuntimeStatus | null {
  try {
    const file = safePath(cwd, `.trellis/.runtime/hooks/${platform}.json`);
    if (!fs.lstatSync(file).isFile() || fs.statSync(file).size > 65536)
      return null;
    const value = JSON.parse(fs.readFileSync(file, "utf8")) as RuntimeStatus;
    return value?.schema === 1 &&
      typeof value.last_status === "string" &&
      typeof value.last_hook_at === "string" &&
      Number.isFinite(Date.parse(value.last_hook_at)) &&
      Number.isInteger(value.last_output_chars) &&
      (value.last_output_chars ?? -1) >= 0
      ? value
      : null;
  } catch {
    return null;
  }
}
const T3_DISCUSSION_STRAY_CLASSIC_PATHS = [
  ".trellis/scripts",
  ".trellis/tasks",
  ".trellis/.runtime",
  ".trellis/workflow.md",
  ".claude/hooks",
  ".codex/hooks.json",
  ".codex/hooks",
  ".cursor/hooks.json",
  ".cursor/hooks",
  ".agents/hooks.json",
  ".agents/hooks",
  ".kiro/hooks/mini-trellis.json",
  ".zcode/hooks",
  ".codebuddy/hooks",
  ".opencode/plugins/session-start.js",
  ".opencode/plugins/mini-trellis",
  ".pi/extensions/mini-trellis",
  ".omp/extensions/mini-trellis",
] as const;

function findStrayClassicArtifacts(cwd: string): string[] {
  const found: string[] = T3_DISCUSSION_STRAY_CLASSIC_PATHS.filter((rel) =>
    fs.existsSync(path.join(cwd, ...rel.split("/"))),
  );
  const workspaceDir = path.join(cwd, ".trellis", "workspace");
  if (fs.existsSync(workspaceDir) && fs.statSync(workspaceDir).isDirectory()) {
    for (const dev of fs.readdirSync(workspaceDir, { withFileTypes: true })) {
      if (!dev.isDirectory()) continue;
      const devDir = path.join(workspaceDir, dev.name);
      for (const file of fs.readdirSync(devDir)) {
        if (/^journal(?:-[^/\\]+)?\.md$/i.test(file)) {
          found.push(`.trellis/workspace/${dev.name}/${file}`);
        }
      }
    }
  }
  return found;
}

function buildT3DiscussionDoctorReport(
  cwd: string,
  agentsBlock: AgentsBlockState,
  manifest?: MiniTrellisManifest,
): DoctorReport {
  const checks: DoctorCheck[] = [
    manifest
      ? {
          level: "ok",
          name: "profile",
          detail: "t3-discussion profile active",
        }
      : {
          level: "warn",
          name: "profile",
          detail: `t3-discussion detected from AGENTS.md, but ${MANIFEST_PATH} is missing`,
          hint: "Run mini-trellis refresh to recreate the manifest.",
        },
  ];

  const head = readGitHead(cwd);
  checks.push(
    head
      ? {
          level: "ok",
          name: "git-head",
          detail: `Git HEAD ready (${head.slice(0, 7)}) for worktrees`,
        }
      : {
          level: "error",
          name: "git-head",
          detail:
            "Git repository has no valid HEAD commit; T3 Discussion Room worktrees require at least one commit",
          hint: "Run mini-trellis init --t3-discussion or create an initial git commit.",
        },
  );

  const agentsPath = path.join(cwd, "AGENTS.md");
  if (!fs.existsSync(agentsPath)) {
    checks.push({
      level: "error",
      name: "agents-md",
      detail: "AGENTS.md is missing",
      hint: "Run mini-trellis init --t3-discussion or mini-trellis refresh.",
    });
  } else {
    const hasManagedBlock = agentsBlock === "t3-discussion";
    checks.push({
      level: hasManagedBlock ? "ok" : "warn",
      name: "agents-md",
      detail: hasManagedBlock
        ? "AGENTS.md is present with the managed t3-discussion block"
        : agentsBlock === "mini-trellis"
          ? "AGENTS.md contains a classic mini-trellis block instead of t3-discussion"
          : "AGENTS.md exists without the managed t3-discussion block",
      ...(hasManagedBlock
        ? {}
        : {
            hint: "Run mini-trellis init --t3-discussion to append the managed block.",
          }),
    });
  }

  const missingDocsDirs = T3_DISCUSSION_DOCS_DIRS.filter((dir) => {
    const abs = path.join(cwd, ...dir.split("/"));
    return !fs.existsSync(abs) || !fs.statSync(abs).isDirectory();
  });
  checks.push({
    level: missingDocsDirs.length === 0 ? "ok" : "warn",
    name: "docs-structure",
    detail:
      missingDocsDirs.length === 0
        ? "docs/specs, docs/reports, and docs/archive are present"
        : `Missing docs directories: ${missingDocsDirs.join(", ")}`,
    ...(missingDocsDirs.length === 0
      ? {}
      : {
          hint: "Run mini-trellis init --t3-discussion to create missing docs directories.",
        }),
  });

  const skillPresent = fs.existsSync(
    path.join(cwd, ...T3_SPEC_SYNC_SKILL_PATH.split("/")),
  );
  checks.push({
    level: skillPresent ? "ok" : "warn",
    name: "spec-sync-skill",
    detail: skillPresent
      ? `${T3_SPEC_SYNC_SKILL_PATH} is present`
      : `Missing manual spec-sync skill (${T3_SPEC_SYNC_SKILL_PATH})`,
    ...(skillPresent
      ? {}
      : { hint: "Run mini-trellis refresh to restore it." }),
  });

  const strayClassic = findStrayClassicArtifacts(cwd);
  checks.push({
    level: strayClassic.length === 0 ? "ok" : "warn",
    name: "classic-hooks",
    detail:
      strayClassic.length === 0
        ? "no stray classic hooks, scripts, tasks, journals, or runtime files present"
        : `Found stray classic hook/script artifact(s): ${strayClassic.join(", ")}`,
  });

  const knowledge = checkKnowledge(cwd, undefined, { hygiene: true });
  const hygieneClean = knowledge.issues.length === 0 && !knowledge.incomplete;
  checks.push({
    level: hygieneClean ? "ok" : "warn",
    name: "doc-hygiene",
    detail: `${knowledge.counts.documents} active doc(s) checked, ${knowledge.issues.length} finding(s)${knowledge.incomplete ? " (incomplete)" : ""}`,
    ...(hygieneClean
      ? {}
      : { hint: "Run mini-trellis mem check for details." }),
  });

  return {
    ok: checks.every((check) => check.level !== "error"),
    profile: "t3-discussion",
    checks,
    platforms: [],
  };
}

export function buildDoctorReport(cwd: string): DoctorReport {
  let installation: ProjectInstallation;
  try {
    installation = resolveProjectInstallation(cwd);
  } catch (error) {
    if (!(error instanceof ManagedAssetConflict)) throw error;
    const root = resolveSafeProjectRoot(cwd);
    const t3Profile = isT3DiscussionProfile(root);
    return {
      ok: false,
      ...(t3Profile ? { profile: "t3-discussion" as const } : {}),
      checks: [{ level: "error", name: "instructions", detail: error.message }],
      platforms: t3Profile ? [] : [...getConfiguredPlatforms(root)],
    };
  }
  const root = installation.root;
  if (installation.kind === "corrupt") {
    return {
      ok: false,
      checks: [
        {
          level: "error",
          name: "manifest",
          detail: installation.detail,
          hint: `Inspect or remove ${MANIFEST_PATH} before running maintenance commands.`,
        },
      ],
      platforms: [],
    };
  }
  if (installation.kind === "t3-discussion") {
    return buildT3DiscussionDoctorReport(
      root,
      installation.agentsBlock,
      installation.manifest,
    );
  }
  const agentsBlock = installation.agentsBlock;
  if (
    installation.kind === "legacy" ||
    needsTrellisMigration(root, agentsBlock, false)
  ) {
    return {
      ok: false,
      checks: [
        {
          level: "error",
          name: "legacy-trellis",
          detail:
            "Trellis workflow detected; run mini-trellis migrate --dry-run",
        },
      ],
      platforms: [...getConfiguredPlatforms(root)],
    };
  }
  const checks: DoctorCheck[] = [];
  try {
    const base = ".trellis/.runtime/task-locks";
    const dir = safePath(root, base);
    if (fs.existsSync(dir))
      for (const lock of fs
        .readdirSync(dir)
        .filter((name) => /^[a-z0-9-]+\.lock$/.test(name))) {
        const file = safePath(root, `${base}/${lock}/owner.json`);
        let detail = "Owner unknown. Verify whether a writer is active.";
        if (
          fs.existsSync(file) &&
          fs.lstatSync(file).isFile() &&
          fs.statSync(file).size <= 4096
        ) {
          const owner = JSON.parse(fs.readFileSync(file, "utf8"));
          if (Number.isSafeInteger(owner.pid) && owner.pid > 0) {
            detail = `PID ${owner.pid}, since ${owner.since}.`;
            try {
              process.kill(owner.pid, 0);
              detail += " Process present.";
            } catch (error) {
              detail +=
                (error as NodeJS.ErrnoException).code === "ESRCH"
                  ? " Process not found. Check for an interrupted write."
                  : " Process state unknown.";
            }
          }
        }
        checks.push({
          name: "task-lock",
          level: "warn",
          detail: lock + " " + detail,
        });
      }
  } catch {
    checks.push({
      name: "task-lock",
      level: "warn",
      detail: "Could not verify task lock ownership.",
    });
  }
  const exists = (relative: string): boolean =>
    fs.existsSync(path.join(root, relative));

  const runtimeStatus = (platform: AITool): RuntimeStatus | null =>
    readHookStatus(root, platform);

  const workflowReady =
    exists(".trellis") && exists(".trellis/scripts/add_session.py");
  checks.push({
    level: workflowReady ? "ok" : "error",
    name: "memory-layer",
    detail: workflowReady
      ? ".trellis and add_session.py are present"
      : "missing .trellis or .trellis/scripts/add_session.py; run mini-trellis init",
  });
  checks.push(recordingCheck(root));

  const agentsReady = agentsBlock === "mini-trellis";
  checks.push({
    level: agentsReady ? "ok" : "warn",
    name: "instructions",
    detail: agentsReady
      ? "AGENTS.md contains the managed mini-trellis block"
      : "AGENTS.md is missing the managed mini-trellis block; run init to add it",
  });

  const platforms = [...getConfiguredPlatforms(root)];
  const inventory = taskInventory(root, undefined, installation);
  const helpers = [
    "task_record.py",
    "task-record.cjs",
    "common/recording_lock.py",
  ].filter((name) => !exists(".trellis/scripts/" + name));
  checks.push({
    name: "task-readers",
    level: helpers.length ? "error" : "ok",
    detail: helpers.length
      ? "Missing: " + helpers.join(", ")
      : "v1 and Markdown plan readers present",
  });
  checks.push({
    name: "task-inventory",
    level: inventory.issues.length || inventory.legacy ? "warn" : "ok",
    detail: [
      `${inventory.managed} readable v1 records, ${inventory.plans} plan candidates`,
      inventory.legacy
        ? `Legacy selection ${inventory.legacy} needs confirmation`
        : "",
      ...inventory.issues,
    ]
      .filter(Boolean)
      .join(". "),
  });
  const host = sessionHost(root);
  checks.push({
    name: "task-session",
    level: host ? "ok" : "unknown",
    detail: host ?? "No unambiguous session. Use an explicit ID or path.",
  });
  let permission: string | undefined;
  try {
    const selected = selectedState(root);
    permission = selected?.permission;
    const binding = selected?.binding ?? (host ? "unbound" : "no-session");
    checks.push({
      name: "task-binding",
      level: selected ? "ok" : "unknown",
      detail: binding,
      hint:
        binding === "unbound"
          ? "Choose a task with mini-trellis task select <id-or-path>."
          : binding === "no-session"
            ? "Use mini-trellis task context <id-or-path>. In agy, ask the agent to run task select."
            : binding === "explicit-file"
              ? "Using MINI_TRELLIS_TASK_FILE until a task is selected."
              : undefined,
    });
    checks.push({
      name: "task-recovery",
      level: selected ? "ok" : "unknown",
      detail: selected?.source ?? "No selected original verified",
    });
  } catch (error) {
    checks.push({
      name: "task-binding",
      level: "warn",
      detail: "unverified",
      hint: "Run mini-trellis task list and verify the original before using task select again.",
    });
    checks.push({
      name: "task-recovery",
      level: "warn",
      detail: String(error),
    });
  }
  checks.push({
    name: "task-permission",
    level: permission ? "ok" : "unknown",
    detail: permission ?? "No verified managed permission",
  });
  for (const platform of platforms) {
    const supported =
      platform === "codex" ||
      platform === "claude-code" ||
      platform === "antigravity";
    const expected = collectPlatformTemplates(platform);
    const missing = [...(expected?.keys() ?? [])].filter(
      (file) =>
        /mini-trellis-(plan|task)\/SKILL\.md$/.test(file) && !exists(file),
    );
    checks.push({
      name: "task-host-" + platform,
      level: missing.length ? "warn" : supported ? "ok" : "unknown",
      hint: missing.length
        ? `Preview mini-trellis refresh --${AI_TOOLS[platform].cliFlag} --dry-run.`
        : undefined,
      detail: missing.length
        ? "Missing managed skills: " + missing.join(", ")
        : supported
          ? "Automatic task recovery supported. Check the host trigger and runtime below."
          : "Use explicit task ID or path. Automatic session binding unverified.",
    });
  }
  const openCodeVersions = installedOpenCodeVersions(root);
  if (openCodeVersions.length > 1)
    checks.push({
      level: "error",
      name: "opencode-protocol",
      detail:
        "Both V1 and V2 plugins are active; resolve the duplicate entry before refreshing",
    });
  else if (openCodeVersions[0]) {
    const installed = openCodeVersions[0];
    const binary = detectOpenCodeVersion();
    checks.push({
      name: "opencode-protocol",
      level: binary && binary !== installed ? "warn" : "ok",
      detail:
        binary && binary !== installed
          ? `Installed V${installed} plugin differs from local OpenCode V${binary}; use mini-trellis refresh --opencode --opencode-version ${binary} --dry-run to review a switch`
          : `Installed V${installed} plugin; ordinary refresh preserves this protocol${binary ? "" : "; local OpenCode version unavailable"}`,
    });
  }
  for (const platform of Object.keys(AI_TOOLS) as AITool[]) {
    if (platform === "antigravity") {
      if (!platforms.includes(platform)) continue;
      const registration = readAntigravityRegistration(root);
      const name = "antigravity-config";
      if (registration.state === "invalid")
        checks.push({ name, level: "error", detail: registration.detail });
      else if (registration.state === "missing")
        checks.push({
          name,
          level: "error",
          detail:
            "SessionStart is missing; run mini-trellis refresh --antigravity",
        });
      else if (
        registration.state === "legacy-enabled" ||
        registration.state === "legacy-disabled"
      )
        checks.push({
          name,
          level: "warn",
          detail: `SessionStart only (${registration.state}). Run mini-trellis refresh --antigravity to add PreInvocation.`,
        });
      else
        checks.push({
          name,
          level: registration.state === "disabled" ? "warn" : "ok",
          detail: `Antigravity SessionStart and PreInvocation are registered (${registration.state})`,
        });
    }
    if (platform === "zcode") {
      if (!platforms.includes("zcode")) continue;
      const conflict = findZCodeSkillConflict(root, PLATFORM_CHECKS.zcode);
      if (conflict)
        checks.push({
          name: "zcode-skills",
          level: "error",
          detail: `${conflict}: ZCode-local skill conflicts with the shared .agents destination; existing file was kept. Move or rename it before installation`,
        });
    }
    if (platform === "kiro" && exists(".kiro/hooks/mini-trellis.json")) {
      const issue = readKiroHooksIssue(
        path.join(root, ".kiro/hooks/mini-trellis.json"),
        true,
      );
      if (issue)
        checks.push({ name: "kiro-config", level: "error", detail: issue });
    }
    const openCodeVersion = openCodeVersions[0] ?? "1";
    const files =
      platform === "opencode"
        ? [OPENCODE_ENTRIES[openCodeVersion]]
        : PLATFORM_CHECKS[platform];
    const present = files.filter(exists);
    if (present.length === 0) continue;
    const complete = present.length === files.length;
    checks.push({
      level: complete ? "ok" : "warn",
      name: platform,
      detail: complete
        ? platform === "dsh"
          ? "DeepSeek Harness skills are present"
          : `${AI_TOOLS[platform].name} hook and config are present`
        : `${AI_TOOLS[platform].name} is partially configured (${present.length}/${files.length} files)`,
    });
    if (platform === "codebuddy" && exists(".codebuddy/settings.json")) {
      const issue = readCodeBuddySettingsIssue(
        path.join(root, ".codebuddy/settings.json"),
        true,
      );
      if (issue)
        checks.push({
          name: "codebuddy-config",
          level: "error",
          detail: issue,
        });
    }
    if (platform === "zcode") {
      if (exists(".zcode/config.json")) {
        const file = path.join(root, ".zcode/config.json");
        const issue = readZCodeConfigIssue(file, true);
        if (issue)
          checks.push({ name: "zcode-config", level: "error", detail: issue });
        else {
          const config = JSON.parse(fs.readFileSync(file, "utf8")) as {
            hooks?: {
              enabled?: boolean;
              events?: { SessionStart?: { hooks: { enabled?: boolean }[] }[] };
            };
          };
          if (
            config.hooks?.enabled === false ||
            config.hooks?.events?.SessionStart?.some((group) =>
              group.hooks.some(
                (hook) =>
                  hook.enabled === false &&
                  zcodeHookReferencesPaths(hook, [
                    ".zcode/hooks/session-start.py",
                  ]),
              ),
            )
          )
            checks.push({
              name: "zcode-config",
              level: "warn",
              detail:
                "ZCode hooks or a SessionStart declaration is disabled; user choices were preserved",
            });
        }
      }
      checks.push({
        name: "zcode-trust",
        level: "unknown",
        detail:
          "project hook trust is owned by ZCode; in Desktop Settings > Hooks, select this project, or use standalone CLI `zcode hooks trust review --workspace . --json` and `zcode hooks trust status --workspace . --json`. Match the host's workspace path. Review before granting a digest; changed declarations may need new trust. Older builds may ignore project hooks. Skills and project knowledge do not require a user-level bridge",
      });
    }
    if (complete) {
      const [triggerPath, marker] =
        platform === "opencode" && openCodeVersion === "2"
          ? [OPENCODE_ENTRIES["2"], 'ctx.session.hook("context"']
          : TRIGGER_MARKERS[platform];
      let triggerLevel: DoctorLevel = "unknown";
      let triggerDetail = "host delivery is unknown until a real session runs";
      try {
        const content = fs.readFileSync(path.join(root, triggerPath), "utf8");
        if (content.includes(marker)) {
          triggerLevel = "ok";
          triggerDetail = `trigger asset contains ${marker}`;
        } else {
          triggerLevel = "warn";
          triggerDetail = `trigger asset does not contain ${marker}`;
        }
      } catch {
        triggerLevel = "warn";
        triggerDetail = "trigger asset could not be read";
      }
      checks.push({
        level: triggerLevel,
        name: `${platform}-trigger`,
        detail: triggerDetail,
      });
      if (platform === "dsh") continue;
      if (platform === "cursor") {
        const issue = readCursorHooksConfigIssue(
          path.join(root, ".cursor/hooks.json"),
          true,
        );
        if (issue) {
          checks.push({
            level: "warn",
            name: "cursor-config",
            detail: `.cursor/hooks.json: ${issue}; invalid configuration is kept`,
          });
        }
      }
      const runtime = runtimeStatus(platform);
      if (!runtime) {
        checks.push({
          level: "unknown",
          name: `${platform}-runtime`,
          detail:
            platform === "codex"
              ? "no real hook execution observed; ensure Codex trusts this project, then use /hooks to review/trust the project hook and start a new session"
              : platform === "cursor"
                ? "no real local hook execution observed; Cursor-managed cloud agents do not run sessionStart"
                : platform === "zcode"
                  ? "no hook execution observed; review/trust the project hook in ZCode, then start a new session. Config presence does not prove trust or model delivery"
                  : platform === "antigravity"
                    ? "no hook execution observed; check /hooks in agy or Customizations in the desktop host, then start a new session"
                    : "no real hook execution observed; run one host session",
        });
      } else {
        checks.push(observedHook(platform, runtime));
      }
    }
  }

  if (platforms.length === 0) {
    checks.push({
      level: "warn",
      name: "platforms",
      detail: `no host detected; choose ${Object.values(AI_TOOLS)
        .map((tool) => `--${tool.cliFlag}`)
        .join(", ")}`,
    });
  }

  return {
    ok: checks.every((check) => check.level !== "error"),
    checks,
    platforms,
  };
}

export function runDoctor(
  options: { json?: boolean; cwd?: string } = {},
): DoctorReport {
  const report = buildDoctorReport(options.cwd ?? process.cwd());
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(chalk.bold("mini-trellis doctor\n"));
    for (const check of report.checks) {
      const icon =
        check.level === "ok"
          ? "✓"
          : check.level === "warn"
            ? "!"
            : check.level === "unknown"
              ? "?"
              : "✗";
      const color =
        check.level === "ok"
          ? chalk.green
          : check.level === "warn"
            ? chalk.yellow
            : check.level === "unknown"
              ? chalk.gray
              : chalk.red;
      console.log(`${color(icon)} ${check.name}: ${check.detail}`);
      if (check.hint) console.log(`  ${check.hint}`);
    }
    console.log();
    console.log(
      report.ok
        ? chalk.green("Doctor passed.")
        : chalk.red("Doctor found blocking issues."),
    );
  }
  return report;
}
