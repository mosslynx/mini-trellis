import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import chalk from "chalk";

import { FILE_NAMES } from "../constants/paths.js";
import {
  T3_SPEC_SYNC_SKILL_PATH,
  collectT3DiscussionManagedTemplates,
  t3DiscussionAgentsBlock,
  t3DiscussionAgentsStarter,
  t3DiscussionDocsReadme,
  t3SpecSyncSkillContent,
} from "../templates/t3-discussion/index.js";
import { writeFileAtomic } from "../utils/atomic-write.js";
import { ensureDir, writeFile } from "../utils/file-writer.js";
import {
  MANIFEST_PATH,
  hashContent,
  hashFile,
  writeManifest,
  type MiniTrellisManifest,
} from "../utils/managed-manifest.js";
import { mergeManagedBlockFile } from "../utils/managed-merge.js";
import {
  assertSafeManagedPath,
  lstatIfPresent,
} from "../utils/managed-path-safety.js";
import {
  TRELLIS_BLOCK_END,
  TRELLIS_BLOCK_START,
} from "../utils/managed-paths.js";

export const T3_DISCUSSION_DOCS_DIRS = [
  "docs/specs",
  "docs/reports",
  "docs/archive",
] as const;

const T3_DISCUSSION_GITIGNORE = [
  "node_modules/",
  "dist/",
  ".DS_Store",
  ".env",
  ".env.*",
  "",
].join("\n");

const NOT_A_GIT_REPO_RE = /not a git repository/i;
const UNBORN_OR_NOT_REPO_RE =
  /not a git repository|needed a single revision|unknown revision|not a valid object name/i;
const GIT_ENV: NodeJS.ProcessEnv = { ...process.env, LC_ALL: "C", LANG: "C" };

export interface GitBootstrapResult {
  action:
    | "existing-head"
    | "initialized-and-committed"
    | "committed-unborn-head";
  sha: string;
}

function runGitProbe(
  cwd: string,
  args: readonly string[],
): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: GIT_ENV,
  });
  if (res.error) throw res.error;
  return {
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

export function readGitHead(cwd: string): string | null {
  const res = runGitProbe(cwd, ["rev-parse", "--verify", "HEAD"]);
  if (res.status === 0) {
    const sha = res.stdout.trim();
    return sha || null;
  }
  if (
    (res.status === 1 || res.status === 128) &&
    UNBORN_OR_NOT_REPO_RE.test(res.stderr)
  ) {
    if (
      NOT_A_GIT_REPO_RE.test(res.stderr) &&
      lstatIfPresent(path.join(cwd, ".git")) !== null
    ) {
      throw new Error(
        `git rev-parse --verify HEAD failed (exit ${String(res.status)}): ${res.stderr.trim()}`,
      );
    }
    return null;
  }
  throw new Error(
    `git rev-parse --verify HEAD failed (exit ${String(res.status)}): ${res.stderr.trim()}`,
  );
}

function isGitWorkTree(cwd: string): boolean {
  const res = runGitProbe(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (res.status === 0) return res.stdout.trim() === "true";
  if (
    res.status === 128 &&
    NOT_A_GIT_REPO_RE.test(res.stderr) &&
    lstatIfPresent(path.join(cwd, ".git")) === null
  ) {
    return false;
  }
  throw new Error(
    `git rev-parse --is-inside-work-tree failed (exit ${String(res.status)}): ${res.stderr.trim()}`,
  );
}

function isPathInGitIndex(cwd: string, rel: string): boolean {
  const res = runGitProbe(cwd, ["ls-files", "--error-unmatch", "--", rel]);
  return res.status === 0;
}

function gitConfigValue(cwd: string, key: string): string | null {
  const res = runGitProbe(cwd, ["config", "--get", key]);
  if (res.status === 0) return res.stdout.trim() || null;
  if (res.status === 1) return null;
  throw new Error(
    `git config --get ${key} failed (exit ${String(res.status)}): ${res.stderr.trim()}`,
  );
}

function fileMatchesText(filePath: string, expected: string): boolean {
  try {
    return fs.readFileSync(filePath, "utf8") === expected;
  } catch {
    return false;
  }
}

/** Collect only the fixed allowlist of T3-owned scaffold paths for an unborn baseline commit. */
function collectUnbornScaffoldPaths(
  root: string,
  manifest: MiniTrellisManifest,
  createdThisRun: ReadonlySet<string>,
): string[] {
  const paths = new Set<string>([MANIFEST_PATH]);

  const agentsHash = manifest.files[FILE_NAMES.AGENTS];
  const actualAgentsHash = hashFile(path.join(root, FILE_NAMES.AGENTS));
  if (
    typeof agentsHash === "string" &&
    agentsHash.length > 0 &&
    actualAgentsHash !== null &&
    actualAgentsHash === agentsHash &&
    !isPathInGitIndex(root, FILE_NAMES.AGENTS)
  ) {
    paths.add(FILE_NAMES.AGENTS);
  }

  const skillHash = manifest.files[T3_SPEC_SYNC_SKILL_PATH];
  const actualSkillHash = hashFile(
    path.join(root, ...T3_SPEC_SYNC_SKILL_PATH.split("/")),
  );
  if (
    typeof skillHash === "string" &&
    skillHash.length > 0 &&
    actualSkillHash !== null &&
    actualSkillHash === skillHash &&
    actualSkillHash === hashContent(t3SpecSyncSkillContent) &&
    !isPathInGitIndex(root, T3_SPEC_SYNC_SKILL_PATH)
  ) {
    paths.add(T3_SPEC_SYNC_SKILL_PATH);
  }

  if (
    !isPathInGitIndex(root, "docs/README.md") &&
    (createdThisRun.has("docs/README.md") ||
      fileMatchesText(
        path.join(root, "docs", "README.md"),
        t3DiscussionDocsReadme,
      ))
  ) {
    paths.add("docs/README.md");
  }

  for (const dir of T3_DISCUSSION_DOCS_DIRS) {
    const keepRel = `${dir}/.gitkeep`;
    const keepAbs = path.join(root, ...keepRel.split("/"));
    if (
      !isPathInGitIndex(root, keepRel) &&
      fs.existsSync(keepAbs) &&
      fs.statSync(keepAbs).size === 0
    ) {
      paths.add(keepRel);
    }
  }

  if (
    !isPathInGitIndex(root, ".gitignore") &&
    fileMatchesText(path.join(root, ".gitignore"), T3_DISCUSSION_GITIGNORE)
  ) {
    paths.add(".gitignore");
  }

  return [...paths].sort();
}

export function bootstrapT3DiscussionGit(
  cwd: string,
  scaffoldedFiles: readonly string[],
): GitBootstrapResult {
  const existingHead = readGitHead(cwd);
  if (existingHead) {
    return { action: "existing-head", sha: existingHead };
  }

  const alreadyRepo = isGitWorkTree(cwd);
  const toStage = new Set<string>(scaffoldedFiles);

  if (!alreadyRepo) {
    execFileSync("git", ["-C", cwd, "init"], { stdio: "pipe", env: GIT_ENV });
  }

  const gitignorePath = path.join(cwd, ".gitignore");
  if (!fs.existsSync(gitignorePath) && !isPathInGitIndex(cwd, ".gitignore")) {
    writeFileAtomic(gitignorePath, T3_DISCUSSION_GITIGNORE);
    toStage.add(".gitignore");
  }

  const stageList = [...toStage].sort();

  // Stage and commit in an isolated temporary index so pre-existing staged user
  // files in an unborn repo are neither committed nor clobbered. Explicit paths
  // use `-f` so a user `.gitignore` matching `.trellis/` or `.agents/` cannot
  // block the baseline commit of our own T3 files.
  const tmpIndexDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "mini-trellis-idx-"),
  );
  const tempIndex = path.join(tmpIndexDir, "index");
  const tempEnv = { ...GIT_ENV, GIT_INDEX_FILE: tempIndex };
  try {
    execFileSync("git", ["-C", cwd, "add", "-f", "--", ...stageList], {
      stdio: "pipe",
      env: tempEnv,
    });

    const commitArgs = ["-C", cwd];
    if (!gitConfigValue(cwd, "user.name")) {
      commitArgs.push("-c", "user.name=mini-trellis");
    }
    if (!gitConfigValue(cwd, "user.email")) {
      commitArgs.push("-c", "user.email=mini-trellis@local");
    }
    commitArgs.push(
      "commit",
      "-m",
      "chore: initialize mini-trellis t3-discussion",
    );
    execFileSync("git", commitArgs, { stdio: "pipe", env: tempEnv });
  } finally {
    fs.rmSync(tmpIndexDir, { recursive: true, force: true });
  }

  // Sync the real index for ONLY our newly committed paths so they match HEAD
  // cleanly while leaving any pre-existing staged user paths untouched.
  execFileSync("git", ["-C", cwd, "add", "-f", "--", ...stageList], {
    stdio: "pipe",
    env: GIT_ENV,
  });

  const sha = readGitHead(cwd);
  if (!sha) {
    throw new Error(
      "Git baseline commit completed, but HEAD could not be resolved.",
    );
  }
  return {
    action: alreadyRepo ? "committed-unborn-head" : "initialized-and-committed",
    sha,
  };
}

export async function initT3Discussion(
  cwd: string,
  existingManifest?: MiniTrellisManifest,
): Promise<void> {
  const root = fs.realpathSync(cwd);
  const managedTemplates = collectT3DiscussionManagedTemplates();

  for (const relative of [
    ...managedTemplates.keys(),
    FILE_NAMES.AGENTS,
    MANIFEST_PATH,
    "docs/README.md",
    ...T3_DISCUSSION_DOCS_DIRS.map((dir) => `${dir}/.gitkeep`),
  ]) {
    assertSafeManagedPath(root, relative, { followLeaf: true });
  }

  const createdThisRun = new Set<string>();
  let createdOwnedAgents = false;

  const agentsPath = path.join(root, FILE_NAMES.AGENTS);
  if (!fs.existsSync(agentsPath)) {
    const preStagedAgents = isPathInGitIndex(root, FILE_NAMES.AGENTS);
    writeFileAtomic(agentsPath, t3DiscussionAgentsStarter);
    if (!preStagedAgents) {
      createdThisRun.add(FILE_NAMES.AGENTS);
      createdOwnedAgents = true;
    }
    console.log(chalk.blue("📄 Created AGENTS.md (t3-discussion starter)"));
  } else {
    // Pre-existing AGENTS.md belongs to the user; update only the managed block
    // on disk and never sweep or overwrite its Git index entry.
    const changed = mergeManagedBlockFile(
      agentsPath,
      t3DiscussionAgentsBlock,
      TRELLIS_BLOCK_START,
      TRELLIS_BLOCK_END,
    );
    if (changed) {
      console.log(
        chalk.blue(
          "📄 Updated mini-trellis (t3-discussion) block in AGENTS.md",
        ),
      );
    }
  }

  const docsReadmePath = path.join(root, "docs", "README.md");
  if (!fs.existsSync(docsReadmePath)) {
    ensureDir(path.dirname(docsReadmePath));
    writeFileAtomic(docsReadmePath, t3DiscussionDocsReadme);
    createdThisRun.add("docs/README.md");
  }

  for (const dir of T3_DISCUSSION_DOCS_DIRS) {
    const absDir = path.join(root, ...dir.split("/"));
    ensureDir(absDir);
    if (fs.readdirSync(absDir).length === 0) {
      const keepRel = `${dir}/.gitkeep`;
      writeFileAtomic(path.join(root, ...keepRel.split("/")), "");
      createdThisRun.add(keepRel);
    }
  }

  const writtenManaged = new Set<string>();
  for (const [relative, content] of managedTemplates) {
    const absPath = path.join(root, ...relative.split("/"));
    ensureDir(path.dirname(absPath));
    const wrote = await writeFile(absPath, content);
    if (wrote) {
      writtenManaged.add(relative);
      createdThisRun.add(relative);
    }
  }

  const manifest: MiniTrellisManifest = existingManifest
    ? {
        ...existingManifest,
        profile: "t3-discussion",
        files: { ...existingManifest.files },
      }
    : { version: 1, profile: "t3-discussion", files: {} };
  if (createdOwnedAgents) {
    manifest.files[FILE_NAMES.AGENTS] = hashContent(t3DiscussionAgentsStarter);
  }
  for (const relative of writtenManaged) {
    const content = managedTemplates.get(relative);
    if (!content) continue;
    const actual = hashFile(path.join(root, ...relative.split("/")));
    if (actual === hashContent(content)) {
      manifest.files[relative] = actual;
    }
  }
  writeManifest(root, manifest);
  createdThisRun.add(MANIFEST_PATH);

  const scaffoldPaths = collectUnbornScaffoldPaths(
    root,
    manifest,
    createdThisRun,
  );
  const gitResult = bootstrapT3DiscussionGit(root, scaffoldPaths);

  console.log(
    chalk.green("\n✓ mini-trellis initialized (t3-discussion profile)."),
  );
  console.log(
    chalk.gray(
      `  Docs layout: docs/specs/, docs/reports/, docs/archive/\n` +
        `  Manual skill: ${T3_SPEC_SYNC_SKILL_PATH} (hookless)\n` +
        `  Git HEAD: ${
          gitResult.action === "existing-head"
            ? `preserved (${gitResult.sha.slice(0, 7)})`
            : `created baseline commit (${gitResult.sha.slice(0, 7)})`
        }\n` +
        `  Check docs: mini-trellis mem check\n`,
    ),
  );
}
