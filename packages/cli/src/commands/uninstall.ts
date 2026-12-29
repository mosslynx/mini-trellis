import { workflowDocumentTemplates } from "../configurators/workflow.js";
/**
 * Remove files written by mini-trellis init, plus `.trellis/`.
 * Ownership is the current platform template map, not a hash manifest.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import chalk from "chalk";
import inquirer from "inquirer";

import { DIR_NAMES } from "../constants/paths.js";
import {
  collectPlatformTemplates,
  getConfiguredPlatforms,
} from "../configurators/index.js";
import {
  isCwdHomedir,
  homedirGuardMessage,
  homedirBypassEnabled,
} from "../utils/cwd-guard.js";
import {
  buildManagedRemovalPlan,
  executeManagedRemovalPlan,
  type ManagedRemovalPlan,
} from "../utils/managed-removal.js";
import { installedOpenCodeVersions } from "../utils/opencode-version.js";
import {
  assertSafeManagedPath,
  ManagedAssetConflict,
} from "../utils/managed-path-safety.js";
import {
  ANTIGRAVITY_HOOKS_PATH,
  readAntigravityRegistration,
} from "../utils/antigravity-hooks.js";
import {
  MANIFEST_PATH,
  hashFile,
  type MiniTrellisManifest,
} from "../utils/managed-manifest.js";
import { resolveProjectInstallation } from "../utils/managed-paths.js";
import {
  configYamlTemplate,
  gitignoreTemplate,
} from "../templates/trellis/index.js";
import { collectT3DiscussionManagedTemplates } from "../templates/t3-discussion/index.js";
import { collectTrellisScriptTemplates } from "../templates/extract.js";
import { needsTrellisMigration } from "./migrate.js";

export interface UninstallOptions {
  yes?: boolean;
  dryRun?: boolean;
}

function renderPlan(cwd: string, plan: ManagedRemovalPlan): void {
  const trellisDir = path.join(cwd, DIR_NAMES.WORKFLOW);

  console.log(chalk.bold("\nmini-trellis uninstall plan\n"));

  const deletePaths = plan.deletions
    .filter((d) => !d.missing)
    .map((d) => d.posixPath);
  const removeWholeTrellisDir =
    plan.removeTrellisDir && fs.existsSync(trellisDir);

  console.log(
    chalk.red.bold(
      `Will be deleted (${deletePaths.length + (removeWholeTrellisDir ? 1 : 0)} entries):`,
    ),
  );
  for (const p of deletePaths) {
    console.log(`  ${chalk.red("-")} ${p}`);
  }
  if (removeWholeTrellisDir) {
    console.log(
      `  ${chalk.red("-")} ${DIR_NAMES.WORKFLOW}/  ${chalk.gray(
        "(entire directory — including specs, research, journals, tasks and plans)",
      )}`,
    );
  }

  if (plan.modifications.length > 0) {
    console.log();
    console.log(
      chalk.yellow.bold(
        `Will be modified (${plan.modifications.length} files):`,
      ),
    );
    for (const m of plan.modifications) {
      console.log(
        `  ${chalk.yellow("~")} ${m.posixPath}  ${chalk.gray(`(${m.reason})`)}`,
      );
    }
  }

  console.log();
}

async function promptContinue(isT3Discussion: boolean): Promise<boolean> {
  const { proceed } = await inquirer.prompt<{ proceed: boolean }>([
    {
      type: "confirm",
      name: "proceed",
      message: isT3Discussion
        ? "Remove mini-trellis managed files from this project?"
        : "Remove mini-trellis and delete .trellis/ from this project?",
      default: false,
    },
  ]);
  return proceed;
}

const MANAGED_TRELLIS_FILES = new Set([
  ".trellis/.mini-trellis-manifest.json",
  ".trellis/.developer",
  ".trellis/.version",
]);

function isPythonBytecodeUnderScripts(rel: string): boolean {
  return rel.startsWith(".trellis/scripts/") && /\.py[co]$/.test(rel);
}

function isManagedTrellisFile(
  cwd: string,
  rel: string,
  scriptTemplates: ReadonlyMap<string, string>,
  manifest?: MiniTrellisManifest,
): boolean {
  if (
    MANAGED_TRELLIS_FILES.has(rel) ||
    rel.startsWith(".trellis/.runtime/") ||
    isPythonBytecodeUnderScripts(rel)
  ) {
    return true;
  }
  if (!scriptTemplates.has(rel)) return false;
  const expectedHash = manifest?.files[rel];
  if (typeof expectedHash === "string" && expectedHash.length > 0) {
    return hashFile(path.join(cwd, ...rel.split("/"))) === expectedHash;
  }
  return true;
}

export function collectUncommittedTrellisData(
  cwd: string,
  manifest?: MiniTrellisManifest,
): string[] {
  const w = DIR_NAMES.WORKFLOW;
  const scriptTemplates = collectTrellisScriptTemplates();
  const templates = new Map([
    ...workflowDocumentTemplates(),
    [`${w}/config.yaml`, configYamlTemplate],
    [`${w}/.gitignore`, gitignoreTemplate],
  ]);
  function reproducible(rel: string): boolean {
    const expected = templates.get(rel);
    if (expected === undefined) return false;
    const file = path.join(cwd, rel);
    return (
      fs.lstatSync(file).isFile() && fs.readFileSync(file, "utf8") === expected
    );
  }
  const gitPaths = (args: string[]): string[] =>
    execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split("\0")
      .filter(Boolean);
  try {
    // Include ignored files. Session selection is optional and may have been cleared.
    const untracked = gitPaths(["ls-files", "--others", "-z", "--", w]);
    const tracked = gitPaths([
      "status",
      "--porcelain=v1",
      "--no-renames",
      "--untracked-files=no",
      "-z",
      "--",
      w,
    ]);
    return [
      ...new Set([
        ...tracked
          .map((entry) => entry.slice(3))
          .filter(
            (rel) => !isManagedTrellisFile(cwd, rel, scriptTemplates, manifest),
          ),
        ...untracked.filter(
          (rel) =>
            !isManagedTrellisFile(cwd, rel, scriptTemplates, manifest) &&
            !reproducible(rel),
        ),
      ]),
    ];
  } catch {
    // Without Git, only exact starter documents and known classic managed files are recoverable.
    const unverified: string[] = [];
    function visit(dir: string): void {
      for (const item of fs.readdirSync(path.join(cwd, dir), {
        withFileTypes: true,
      })) {
        const rel = dir + "/" + item.name;
        if (item.isDirectory()) visit(rel);
        else if (
          !isManagedTrellisFile(cwd, rel, scriptTemplates, manifest) &&
          !reproducible(rel)
        )
          unverified.push(rel);
      }
    }
    visit(w);
    return unverified;
  }
}

function dirtyUninstallBypassEnabled(): boolean {
  return process.env.TRELLIS_ALLOW_DIRTY_UNINSTALL === "1";
}

function collectOwnedPaths(cwd: string): Record<string, string> {
  const canonicalRoot = fs.realpathSync(cwd);
  const hashes: Record<string, string> = {};
  assertSafeManagedPath(canonicalRoot, FILE_NAMES_AGENTS, { followLeaf: true });
  hashes[FILE_NAMES_AGENTS] = "";
  const platforms = getConfiguredPlatforms(cwd);
  for (const id of platforms) {
    if (id === "antigravity") {
      const registration = readAntigravityRegistration(cwd);
      if (registration.state === "invalid")
        throw new ManagedAssetConflict(
          ANTIGRAVITY_HOOKS_PATH,
          registration.detail,
        );
    }
    const versions =
      id === "opencode" ? installedOpenCodeVersions(cwd) : [undefined];
    for (const version of versions) {
      const templates = collectPlatformTemplates(id, {
        opencodeVersion: version,
      });
      if (!templates) continue;
      for (const rel of templates.keys()) {
        assertSafeManagedPath(canonicalRoot, rel, { followLeaf: true });
        hashes[rel] = "";
      }
    }
  }
  return hashes;
}

function collectT3DiscussionOwnedPaths(
  root: string,
  manifest?: MiniTrellisManifest,
): Record<string, string> {
  const canonicalRoot = fs.realpathSync(root);
  const hashes: Record<string, string> = {
    [FILE_NAMES_AGENTS]: "",
  };
  if (manifest) {
    const managed = collectT3DiscussionManagedTemplates();
    for (const [rel, recordedHash] of Object.entries(manifest.files)) {
      if (!managed.has(rel)) continue;
      if (typeof recordedHash !== "string" || recordedHash.length === 0)
        continue;
      const abs = assertSafeManagedPath(canonicalRoot, rel, {
        followLeaf: true,
      });
      const actualHash = hashFile(abs);
      if (actualHash !== null && actualHash === recordedHash) {
        hashes[rel] = recordedHash;
      }
    }
  }
  const manifestAbs = assertSafeManagedPath(canonicalRoot, MANIFEST_PATH, {
    followLeaf: true,
  });
  if (fs.existsSync(manifestAbs)) {
    hashes[MANIFEST_PATH] = "";
  }
  return hashes;
}

const FILE_NAMES_AGENTS = "AGENTS.md";

export async function uninstall(options: UninstallOptions = {}): Promise<void> {
  if (isCwdHomedir() && !homedirBypassEnabled()) {
    console.error(chalk.red(homedirGuardMessage("uninstall")));
    process.exit(1);
  }

  const installation = resolveProjectInstallation(process.cwd());
  if (installation.kind === "corrupt") {
    throw new ManagedAssetConflict(MANIFEST_PATH, installation.detail);
  }

  if (
    installation.kind === "legacy" ||
    (installation.kind !== "t3-discussion" &&
      needsTrellisMigration(installation.root, installation.agentsBlock, false))
  ) {
    throw new Error(
      "Legacy Trellis workflow detected; run mini-trellis migrate --dry-run or remove it manually before uninstalling.",
    );
  }

  if (installation.kind === "none") {
    console.log(chalk.gray("mini-trellis is not installed in this project."));
    return;
  }

  const root = installation.root;
  const isT3Discussion = installation.kind === "t3-discussion";
  const manifest = installation.manifest;
  const hashes = isT3Discussion
    ? collectT3DiscussionOwnedPaths(root, manifest)
    : collectOwnedPaths(root);
  const plan = buildManagedRemovalPlan(root, hashes, { manifest });
  if (isT3Discussion) {
    plan.removeTrellisDir = false;
  }
  renderPlan(root, plan);
  if (isT3Discussion && !installation.manifest) {
    console.warn(
      chalk.yellow(
        `Note: ${MANIFEST_PATH} is missing; only the managed AGENTS.md block will be removed.`,
      ),
    );
  }

  const uncommitted = isT3Discussion
    ? []
    : collectUncommittedTrellisData(root, manifest);
  if (uncommitted.length > 0) {
    console.warn(
      chalk.red.bold(
        `\n⚠ ${uncommitted.length} uncommitted or unverified path(s) under .trellis/ ` +
          `will be permanently deleted with no backup:`,
      ),
    );
    for (const p of uncommitted.slice(0, 20)) {
      console.warn(chalk.red(`    ${p}`));
    }
    if (uncommitted.length > 20) {
      console.warn(chalk.red(`    … and ${uncommitted.length - 20} more`));
    }
    console.warn(
      chalk.yellow(
        "Back up these files outside .trellis/ first, including files ignored by Git.\n",
      ),
    );
  }

  if (options.dryRun) {
    console.log(chalk.gray("Dry run — no files were modified."));
    return;
  }

  if (uncommitted.length > 0 && options.yes && !dirtyUninstallBypassEnabled()) {
    console.error(
      chalk.red(
        "Refusing to uninstall with --yes while .trellis/ has uncommitted user data. " +
          "Back up the files first. Run without --yes to review and confirm removal.",
      ),
    );
    process.exit(1);
  }

  if (!options.yes) {
    if (!process.stdin.isTTY) {
      console.error(
        chalk.red(
          "Refusing to prompt for confirmation in a non-interactive shell. " +
            "Pass --yes/-y to confirm or --dry-run to preview.",
        ),
      );
      readline.createInterface({ input: process.stdin }).close();
      process.exit(1);
    }

    const ok = await promptContinue(isT3Discussion);
    if (!ok) {
      console.log(chalk.yellow("Uninstall cancelled. No files modified."));
      return;
    }
  }

  const summary = executeManagedRemovalPlan(root, plan);

  console.log();
  console.log(
    chalk.green(
      `Uninstalled mini-trellis: ${summary.deletedFiles} files deleted, ` +
        `${summary.modifiedFiles} files modified, ` +
        `${summary.deletedDirs} directories removed.`,
    ),
  );
}
