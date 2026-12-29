/**
 * Ownership-aware removal planning for `uninstall`.
 * Paths come from the current platform template maps, not a hash manifest.
 */

import fs from "node:fs";
import path from "node:path";

import {
  MANIFEST_PATH,
  type MiniTrellisManifest,
  readManifest,
} from "./managed-manifest.js";
import { DIR_NAMES, FILE_NAMES } from "../constants/paths.js";
import { scrubKiroHooks } from "./kiro-hooks.js";
import { scrubZCodeConfig } from "./zcode-config.js";
import {
  ANTIGRAVITY_HOOKS_PATH,
  scrubAntigravityHooks,
} from "./antigravity-hooks.js";
import { ALL_MANAGED_DIRS } from "../configurators/index.js";
import {
  scrubCodexConfigToml,
  scrubHooksJson,
  scrubManagedMarkdownBlock,
  scrubPiSettings,
  type ScrubResult,
} from "./uninstall-scrubbers.js";
import {
  cleanupEmptyDirs,
  TRELLIS_BLOCK_END,
  TRELLIS_BLOCK_START,
} from "./managed-paths.js";

import {
  assertSafeManagedPath,
  lstatIfPresent,
} from "./managed-path-safety.js";
export {
  assertSafeManagedPath,
  lstatIfPresent,
  validateManagedRelativePath,
} from "./managed-path-safety.js";

export interface StructuredFileSpec {
  posixPath: string;
  reason: string;
  scrub: (content: string, deletedPaths: readonly string[]) => ScrubResult;
}

export interface PlannedDeletion {
  posixPath: string;
  absPath: string;
  missing: boolean;
}

export interface PlannedModification {
  posixPath: string;
  absPath: string;
  reason: string;
  result: ScrubResult;
}

export interface ManagedRemovalPlan {
  deletions: PlannedDeletion[];
  modifications: PlannedModification[];
  removeTrellisDir: boolean;
  managedEmptyDirs?: readonly string[];
  allPosixPaths: string[];
}

export interface BuildManagedRemovalPlanOptions {
  strictPaths?: boolean;
  manifest?: MiniTrellisManifest;
}

export function buildStructuredFileSpecs(
  manifest?: MiniTrellisManifest,
): Map<string, StructuredFileSpec> {
  const specs: StructuredFileSpec[] = [
    {
      posixPath: ANTIGRAVITY_HOOKS_PATH,
      reason:
        "Remove mini-trellis SessionStart; preserve other Antigravity hooks",
      scrub: (content) => scrubAntigravityHooks(content, manifest),
    },
    {
      posixPath: ".kiro/hooks/mini-trellis.json",
      reason: "Remove mini-trellis SessionStart; preserve other Kiro hooks",
      scrub: scrubKiroHooks,
    },
    {
      posixPath: ".zcode/config.json",
      reason:
        "Strip mini-trellis hooks; preserve ZCode user settings and hooks",
      scrub: scrubZCodeConfig,
    },
    ...(
      [
        ".claude/settings.json",
        ".codex/hooks.json",
        ".codebuddy/settings.json",
      ] as const
    ).map(
      (posixPath): StructuredFileSpec => ({
        posixPath,
        reason: "Strip mini-trellis hooks; preserve user fields",
        scrub: (content, deletedPaths) =>
          scrubHooksJson(content, deletedPaths, "nested"),
      }),
    ),
    {
      posixPath: ".cursor/hooks.json",
      reason: "Strip mini-trellis sessionStart; preserve user hooks",
      scrub: (content, deletedPaths) =>
        scrubHooksJson(content, deletedPaths, "flat"),
    },
    {
      posixPath: ".opencode/package.json",
      reason:
        "Preserve shared OpenCode package configuration and host SDK dependencies",
      // The host pins this SDK and user plugins can import it. It is not
      // exclusively owned by mini-trellis, even if init first added it.
      scrub: (content) => ({ content, fullyEmpty: false }),
    },
    {
      posixPath: ".pi/settings.json",
      reason:
        "Strip mini-trellis extension/prompts entries; preserve user fields",
      scrub: (content) => scrubPiSettings(content),
    },
    {
      posixPath: ".codex/config.toml",
      reason: "Remove mini-trellis project_doc_fallback_filenames and notes",
      scrub: (content) => scrubCodexConfigToml(content),
    },
    {
      posixPath: FILE_NAMES.AGENTS,
      reason: "Strip mini-trellis managed block; preserve user instructions",
      scrub: (content) =>
        scrubManagedMarkdownBlock(
          content,
          TRELLIS_BLOCK_START,
          TRELLIS_BLOCK_END,
        ),
    },
  ];

  return new Map(specs.map((spec) => [spec.posixPath, spec]));
}

const MANAGED_DIR_SET = new Set<string>(ALL_MANAGED_DIRS);

function computeManagedEmptyDirs(
  deletions: readonly PlannedDeletion[],
): string[] {
  const dirs = new Set<string>();
  for (const deletion of deletions) {
    if (deletion.missing) continue;
    let current = path.posix.dirname(deletion.posixPath);
    let insideManaged = false;
    while (current !== "." && current.length > 0) {
      if (MANAGED_DIR_SET.has(current)) insideManaged = true;
      if (insideManaged && current !== DIR_NAMES.WORKFLOW) {
        dirs.add(current);
      }
      const parent = path.posix.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return [...dirs];
}

export function buildManagedRemovalPlan(
  cwd: string,
  hashes: Record<string, string>,
  options: BuildManagedRemovalPlanOptions = {},
): ManagedRemovalPlan {
  const canonicalCwd = fs.realpathSync(cwd);
  const structured = buildStructuredFileSpecs(
    "manifest" in options ? options.manifest : readManifest(canonicalCwd),
  );
  const allPosixPaths = Object.keys(hashes);
  const deletions: PlannedDeletion[] = [];
  const modifications: PlannedModification[] = [];

  for (const posixPath of allPosixPaths) {
    const absPath = assertSafeManagedPath(canonicalCwd, posixPath, {
      followLeaf: true,
    });
    const stat = lstatIfPresent(absPath);
    const spec = structured.get(posixPath);

    if (!spec) {
      deletions.push({
        posixPath,
        absPath,
        missing: stat === null,
      });
      continue;
    }

    if (options.strictPaths) {
      if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
        deletions.push({ posixPath, absPath, missing: stat === null });
        continue;
      }
    } else if (!stat) {
      deletions.push({ posixPath, absPath, missing: true });
      continue;
    }

    const content = fs.readFileSync(absPath, "utf-8");
    const result = spec.scrub(content, allPosixPaths);
    if (!result.fullyEmpty && result.content === content) {
      if (options.strictPaths)
        throw new Error(
          `Cannot prove Trellis content was removed from structured file: ${posixPath}`,
        );
      continue;
    }
    if (result.fullyEmpty) {
      deletions.push({ posixPath, absPath, missing: false });
    } else {
      modifications.push({
        posixPath,
        absPath,
        reason: spec.reason,
        result,
      });
    }
  }

  return {
    deletions,
    modifications,
    removeTrellisDir: true,
    managedEmptyDirs: computeManagedEmptyDirs(deletions),
    allPosixPaths,
  };
}

export function executeManagedRemovalPlan(
  cwd: string,
  plan: ManagedRemovalPlan,
): { deletedFiles: number; modifiedFiles: number; deletedDirs: number } {
  let deletedFiles = 0;
  let modifiedFiles = 0;

  for (const modification of plan.modifications) {
    fs.writeFileSync(modification.absPath, modification.result.content);
    modifiedFiles += 1;
  }

  const deletedDirCandidates = new Set<string>();
  const orderedDeletions = [
    ...plan.deletions.filter((d) => d.posixPath !== MANIFEST_PATH),
    ...plan.deletions.filter((d) => d.posixPath === MANIFEST_PATH),
  ];
  for (const deletion of orderedDeletions) {
    if (deletion.missing) continue;
    try {
      fs.unlinkSync(deletion.absPath);
      deletedFiles += 1;
      deletedDirCandidates.add(path.posix.dirname(deletion.posixPath));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw new Error(
        `Failed to remove managed file ${deletion.posixPath}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  let deletedDirs = 0;
  const canonicalCwd = fs.realpathSync(cwd);
  const trellisDir = path.join(canonicalCwd, DIR_NAMES.WORKFLOW);
  if (plan.removeTrellisDir) {
    if (lstatIfPresent(trellisDir)) {
      fs.rmSync(trellisDir, { recursive: true, force: true });
      deletedDirs += 1;
    }
  } else {
    const trellisStat = lstatIfPresent(trellisDir);
    if (
      trellisStat &&
      !trellisStat.isSymbolicLink() &&
      trellisStat.isDirectory() &&
      fs.readdirSync(trellisDir).length === 0
    ) {
      fs.rmdirSync(trellisDir);
      deletedDirs += 1;
    }
  }

  for (const dirPosix of deletedDirCandidates) {
    if (dirPosix === "." || dirPosix === "") continue;
    cleanupEmptyDirs(canonicalCwd, dirPosix);
  }

  const sortedManagedDirs = [
    ...(plan.managedEmptyDirs ?? computeManagedEmptyDirs(plan.deletions)),
  ]
    .filter((dir) => dir !== DIR_NAMES.WORKFLOW)
    .sort((left, right) => right.split("/").length - left.split("/").length);
  for (const managedDir of sortedManagedDirs) {
    let abs: string;
    try {
      abs = assertSafeManagedPath(canonicalCwd, managedDir);
    } catch {
      continue;
    }
    const stat = lstatIfPresent(abs);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) continue;
    try {
      if (fs.readdirSync(abs).length !== 0) continue;
      fs.rmdirSync(abs);
      deletedDirs += 1;

      let parentPosix = path.posix.dirname(managedDir);
      while (parentPosix !== "." && parentPosix.length > 0) {
        let parentAbs: string;
        try {
          parentAbs = assertSafeManagedPath(canonicalCwd, parentPosix);
        } catch {
          break;
        }
        const parentStat = lstatIfPresent(parentAbs);
        if (
          !parentStat ||
          parentStat.isSymbolicLink() ||
          !parentStat.isDirectory()
        )
          break;
        if (fs.readdirSync(parentAbs).length !== 0) break;
        fs.rmdirSync(parentAbs);
        deletedDirs += 1;
        parentPosix = path.posix.dirname(parentPosix);
      }
    } catch {
      // best-effort directory cleanup
    }
  }

  return { deletedFiles, modifiedFiles, deletedDirs };
}
