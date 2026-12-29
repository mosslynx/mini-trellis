import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveProjectRoot } from "mini-trellis-core/mem";

import { isManagedPath, isManagedRootDir } from "../configurators/index.js";
import { FILE_NAMES } from "../constants/paths.js";
import {
  inspectManifest,
  MANIFEST_PATH,
  type MiniTrellisManifest,
} from "./managed-manifest.js";
import { managedBlockRange } from "./managed-merge.js";
import {
  assertSafeManagedPath,
  ManagedAssetConflict,
} from "./managed-path-safety.js";

export const TRELLIS_BLOCK_START = "<!-- TRELLIS:START -->";
export const TRELLIS_BLOCK_END = "<!-- TRELLIS:END -->";

export type AgentsBlockState =
  | "absent"
  | "mini-trellis"
  | "t3-discussion"
  | "legacy";

export type InstallationState =
  | { kind: "none"; agentsBlock: AgentsBlockState }
  | { kind: "legacy"; agentsBlock: AgentsBlockState }
  | {
      kind: "classic";
      agentsBlock: AgentsBlockState;
      manifest?: MiniTrellisManifest;
    }
  | {
      kind: "t3-discussion";
      agentsBlock: AgentsBlockState;
      manifest?: MiniTrellisManifest;
    }
  | { kind: "corrupt"; detail: string; agentsBlock: AgentsBlockState };

export type ProjectInstallation = InstallationState & { root: string };

/** Single source of truth for project installation identity at a given root. */
export function resolveInstallation(
  root: string,
  agentsBlock: AgentsBlockState = readAgentsBlock(root),
): InstallationState {
  const manifestState = inspectManifest(root);
  if (manifestState.status === "corrupt") {
    return { kind: "corrupt", detail: manifestState.detail, agentsBlock };
  }
  if (manifestState.status === "ok") {
    const isT3 = manifestState.manifest.profile === "t3-discussion";
    if (isT3) {
      if (agentsBlock === "mini-trellis" || agentsBlock === "legacy") {
        return {
          kind: "corrupt",
          detail: `${MANIFEST_PATH} declares t3-discussion, but AGENTS.md contains a ${agentsBlock} block`,
          agentsBlock,
        };
      }
      return {
        kind: "t3-discussion",
        agentsBlock,
        manifest: manifestState.manifest,
      };
    }
    if (agentsBlock === "t3-discussion") {
      return {
        kind: "corrupt",
        detail: `${MANIFEST_PATH} declares classic mini-trellis, but AGENTS.md contains a t3-discussion block`,
        agentsBlock,
      };
    }
    return { kind: "classic", agentsBlock, manifest: manifestState.manifest };
  }
  if (agentsBlock === "t3-discussion") {
    return { kind: "t3-discussion", agentsBlock };
  }
  if (agentsBlock === "legacy") {
    return { kind: "legacy", agentsBlock };
  }
  if (agentsBlock === "mini-trellis") {
    return { kind: "classic", agentsBlock };
  }
  return { kind: "none", agentsBlock };
}

export function samePath(a: string, b: string): boolean {
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

/**
 * Resolve the owning project root without inheriting `$HOME/.trellis` for
 * directories under `$HOME` (including `os.tmpdir()` on Windows).
 */
export function resolveSafeProjectRoot(cwd: string): string {
  const abs = path.resolve(cwd);
  let realCwd: string;
  try {
    realCwd = fs.realpathSync(abs);
  } catch {
    return abs;
  }
  const { root } = resolveProjectRoot(realCwd);
  let home: string;
  try {
    home = fs.realpathSync(os.homedir());
  } catch {
    return root;
  }
  return samePath(root, home) && !samePath(realCwd, home) ? realCwd : root;
}

/** Resolve the owning project root first, then determine installation identity once. */
export function resolveProjectInstallation(cwd: string): ProjectInstallation {
  const root = resolveSafeProjectRoot(cwd);
  return { root, ...resolveInstallation(root) };
}

/** Both products use the same markers. Check their boundaries before ownership. */
export function readAgentsBlock(cwd: string): AgentsBlockState {
  let agents: string;
  try {
    const file = assertSafeManagedPath(
      fs.realpathSync(cwd),
      FILE_NAMES.AGENTS,
      { followLeaf: true },
    );
    if (!fs.existsSync(file)) return "absent";
    agents = fs.readFileSync(file, "utf8");
  } catch (error) {
    throw new ManagedAssetConflict(
      FILE_NAMES.AGENTS,
      error instanceof Error ? error.message : String(error),
    );
  }
  const range = managedBlockRange(
    agents,
    TRELLIS_BLOCK_START,
    TRELLIS_BLOCK_END,
  );
  if (!range) return "absent";
  const block = agents.slice(range.start, range.end);
  if (
    /^# mini-trellis\r?$/m.test(block) &&
    block.includes("Managed by mini-trellis.")
  ) {
    return "mini-trellis";
  }
  if (block.includes("Managed by mini-trellis (t3-discussion).")) {
    return "t3-discussion";
  }
  return "legacy";
}

/** Remove empty managed parents without deleting a managed root directory. */
export function cleanupEmptyDirs(cwd: string, dirPath: string): void {
  const dirPosix = dirPath.replace(/\\/g, "/");
  const segments = dirPosix.split("/");

  if (
    path.posix.isAbsolute(dirPosix) ||
    segments.some(
      (segment) => segment === "" || segment === "." || segment === "..",
    ) ||
    !isManagedPath(dirPosix) ||
    isManagedRootDir(dirPosix)
  ) {
    return;
  }

  const canonicalCwd = fs.realpathSync(cwd);
  const fullPath = path.resolve(canonicalCwd, ...segments);
  const relative = path.relative(canonicalCwd, fullPath);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return;
  }
  if (!fs.existsSync(fullPath)) return;

  try {
    const canonicalFullPath = fs.realpathSync(fullPath);
    const canonicalRelative = path.relative(canonicalCwd, canonicalFullPath);
    if (
      canonicalRelative === "" ||
      canonicalRelative === ".." ||
      canonicalRelative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(canonicalRelative)
    ) {
      return;
    }

    const stat = fs.lstatSync(fullPath);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return;

    if (fs.readdirSync(fullPath).length === 0) {
      fs.rmdirSync(fullPath);
      const parent = path.posix.dirname(dirPosix);
      if (parent !== "." && parent !== dirPosix && !isManagedRootDir(parent)) {
        cleanupEmptyDirs(cwd, parent);
      }
    }
  } catch {
    // Cleanup is best-effort; permission/race failures leave the directory.
  }
}
