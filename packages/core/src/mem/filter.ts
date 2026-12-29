/**
 * Project / time-range / source filters for mem session selection.
 *
 * These primitives belong to mem session filtering only — they are not
 * promoted into a cross-domain `core/internal` until another core subdomain
 * needs exactly the same semantics.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type { MemFilter, MemSessionInfo } from "./types.js";

/** Single-point range check: `since ≤ t ≤ until`. Pass-through when `iso` is
 * undefined or unparseable. Internal-only — session list filtering uses
 * {@link inRangeOverlap}. */
export function inRange(iso: string | undefined, f: MemFilter): boolean {
  if (!iso) return true;
  const t = new Date(iso);
  if (Number.isNaN(+t)) return true;
  if (f.since && t < f.since) return false;
  if (f.until && t > f.until) return false;
  return true;
}

/**
 * Interval-overlap range check for sessions with both a start and an end
 * timestamp. A session is kept iff its lifetime `[start, end]` overlaps the
 * query window `[since, until]`.
 *
 * Long / cross-day sessions (created before `--since` but still active inside
 * the window) must survive — single-point `inRange(created, f)` dropped them.
 *
 * Degenerate inputs:
 *   - both undefined → pass through (no timestamp = don't filter)
 *   - one undefined  → fall back to single-point semantics on the other end
 *   - unparseable iso → defer to the parsable end (or pass through if both bad)
 */
export function inRangeOverlap(
  start: string | undefined,
  end: string | undefined,
  f: MemFilter,
): boolean {
  const s = start ?? end;
  const e = end ?? start;
  if (!s && !e) return true;
  if (f.since && e) {
    const eT = new Date(e);
    if (!Number.isNaN(+eT) && eT < f.since) return false;
  }
  if (f.until && s) {
    const sT = new Date(s);
    if (!Number.isNaN(+sT) && sT > f.until) return false;
  }
  return true;
}

/**
 * Resolve symlinks so `/tmp` and `/private/tmp` compare equal on macOS. When the
 * path itself does not exist, resolve the nearest ancestor that does and keep
 * the remainder, so a session recorded under a directory created later still
 * matches that directory.
 */
function real(p: string): string {
  const abs = path.resolve(p);
  let existing = abs;
  const missing: string[] = [];
  while (!fs.existsSync(existing)) {
    missing.unshift(path.basename(existing));
    const parent = path.dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  let resolved = existing;
  try {
    resolved = fs.realpathSync(existing);
  } catch {
    resolved = existing;
  }
  return path.join(resolved, ...missing);
}

/** True iff `sessionCwd` is within `target` (exact match or descendant
 * directory in the same checkout). When `target` is undefined there is no scoping and everything
 * matches; sessions with an unknown cwd are dropped under scoping. */
export function sameProject(
  sessionCwd: string | undefined,
  target: string | undefined,
): boolean {
  if (!target) return true;
  if (!sessionCwd) return false;
  const a = real(sessionCwd);
  const b = real(target);
  if (a === b) return true;
  if (!a.startsWith(b + path.sep)) return false;
  // A nested checkout owns its sessions even if it shares a parent directory.
  for (let dir = a; dir !== b; dir = path.dirname(dir)) {
    if (
      fs.existsSync(path.join(dir, ".git")) ||
      fs.existsSync(path.join(dir, ".trellis"))
    )
      return false;
    if (dir === path.dirname(dir)) return false;
  }
  return true;
}

type SessionWorkspace = Pick<MemSessionInfo, "cwd" | "cwds">;

export function sessionWorkspaces(session: SessionWorkspace): string[] {
  if (!session.cwds) return session.cwd ? [session.cwd] : [];
  return [...new Set([...(session.cwd ? [session.cwd] : []), ...session.cwds])];
}

/** Resolve the shared `.git` common directory for a checkout or worktree
 * using pure filesystem inspection (no subprocesses). */
function gitCommonDir(dir: string): string | undefined {
  let cur = real(dir);
  for (;;) {
    const dotGit = path.join(cur, ".git");
    const stat = fs.statSync(dotGit, { throwIfNoEntry: false });
    if (stat?.isDirectory()) {
      return fs.existsSync(path.join(dotGit, "HEAD"))
        ? real(dotGit)
        : undefined;
    }
    if (stat?.isFile()) {
      try {
        const text = fs.readFileSync(dotGit, "utf8");
        const match = /^gitdir:\s*(.+)$/m.exec(text);
        if (!match?.[1]) return undefined;
        const gitDir = path.resolve(cur, match[1].trim());
        const commonFile = path.join(gitDir, "commondir");
        if (fs.existsSync(commonFile)) {
          const common = fs.readFileSync(commonFile, "utf8").trim();
          if (common) return real(path.resolve(gitDir, common));
        }
        return real(gitDir);
      } catch {
        return undefined;
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) return undefined;
    cur = parent;
  }
}

export function sessionInProject(
  session: SessionWorkspace,
  target: string | undefined,
): boolean {
  return (
    !target ||
    sessionWorkspaces(session).some((cwd) => sameProject(cwd, target))
  );
}

/** True iff two sessions belong to the same checkout or Git worktree family. */
export function sameProjectFamily(
  a: SessionWorkspace,
  b: SessionWorkspace,
): boolean {
  const wsA = sessionWorkspaces(a);
  const wsB = sessionWorkspaces(b);
  if (wsA.length === 0 && wsB.length === 0) return true;
  if (wsA.length === 0 || wsB.length === 0) return false;
  for (const dirA of wsA) {
    for (const dirB of wsB) {
      if (sameProject(dirA, dirB) || sameProject(dirB, dirA)) return true;
      const commonA = gitCommonDir(dirA);
      if (commonA && commonA === gitCommonDir(dirB)) return true;
    }
  }
  return false;
}
