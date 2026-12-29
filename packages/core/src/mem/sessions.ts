/**
 * Session orchestration: source fan-out, platform dispatch, sub-agent child
 * merging, session lookup, phase slicing, and the public `listMemSessions`,
 * `searchMemSessions`, and `extractMemDialogue` entry points.
 */

import { sameProjectFamily, sessionInProject } from "./filter.js";
import { MEM_PLATFORMS } from "./platforms.js";
import { buildBrainstormWindows } from "./phase.js";
import {
  grepTokens,
  matchesGrepTokens,
  relevanceScore,
  searchInDialogue,
} from "./search.js";
import {
  MEM_SOURCE_KINDS,
  type DialogueTurn,
  type ExtractMemDialogueOptions,
  type ListMemSessionsOptions,
  type MemDialogueGroup,
  type MemExtractResult,
  type MemFilter,
  type MemPhase,
  type MemSearchMatch,
  type MemSearchResult,
  type MemSessionInfo,
  type MemSourceKind,
  type MemWarning,
  type SearchHit,
  type SearchMemSessionsOptions,
  type TaskPyEvent,
} from "./types.js";

export function dedupeFileWarnings(warnings: readonly MemWarning[]): MemWarning[] {
  const reported = new Set<string>();
  return warnings.filter((warning) => {
    if (
      warning.kind !== "history-gap" &&
      warning.code !== "session-history-unreadable"
    )
      return true;
    const key = JSON.stringify([warning.code, warning.kind, warning.message]);
    if (reported.has(key)) return false;
    reported.add(key);
    return true;
  });
}

export function sessionFileUnreadable(
  warnings: readonly MemWarning[],
  id: string,
): boolean {
  const prefix = `cannot read session ${id} (`;
  return warnings.some(
    (warning) =>
      warning.code === "session-history-unreadable" &&
      warning.message.startsWith(prefix),
  );
}

/** Thrown by `readMemContext` / `extractMemDialogue` when the requested
 * session id cannot be resolved. */
export class MemSessionNotFoundError extends Error {
  readonly sessionId: string;
  readonly warnings: MemWarning[];
  constructor(sessionId: string, warnings: MemWarning[] = []) {
    super(
      sessionFileUnreadable(warnings, sessionId)
        ? `mem session unreadable: ${sessionId}`
        : `mem session not found: ${sessionId}`,
    );
    this.name = "MemSessionNotFoundError";
    this.sessionId = sessionId;
    this.warnings = warnings;
  }
}

/** Fill platform / limit defaults so internal helpers see a complete filter. */
export function resolveFilter(filter?: MemFilter): MemFilter {
  return {
    platform: filter?.platform ?? "all",
    since: filter?.since,
    until: filter?.until,
    cwd: filter?.cwd,
    limit: filter?.limit ?? 50,
  };
}

function inPlatformScope(f: MemFilter, kind: MemSourceKind): boolean {
  return f.platform === "all" || f.platform === kind;
}

/** Search, ID lookup and project summaries need the full set. Apply display
 * limits only after the caller has selected its results. */
export function listAll(
  f: MemFilter,
  warnings: MemWarning[] = [],
  mode: "list" | "lookup" = "list",
): MemSessionInfo[] {
  const all: MemSessionInfo[] = [];
  for (const kind of MEM_SOURCE_KINDS) {
    if (!inPlatformScope(f, kind)) continue;
    // ID lookup scans outside the derived project directory to cover nested
    // workspaces while preserving `f.cwd` as `discoveryCwd` for project-local
    // sessionDir configs. Codex must filter before choosing one copy of each ID.
    const scope =
      mode === "lookup" && kind !== "codex" ? { ...f, cwd: undefined } : f;
    for (const session of MEM_PLATFORMS[kind].list(scope, warnings, f.cwd)) {
      all.push(session);
    }
  }
  all.sort((a, b) =>
    (b.updated ?? b.created ?? "").localeCompare(a.updated ?? a.created ?? ""),
  );
  return all;
}

function extractDialogue(
  s: MemSessionInfo,
  warnings: MemWarning[] = [],
): DialogueTurn[] {
  return MEM_PLATFORMS[s.platform].extract(s, warnings);
}

function searchSession(
  s: MemSessionInfo,
  kw: string,
  warnings: MemWarning[] = [],
): SearchHit {
  return MEM_PLATFORMS[s.platform].search(s, kw, warnings);
}

function collectTurnsAndEvents(
  s: MemSessionInfo,
  warnings: MemWarning[] = [],
): { turns: DialogueTurn[]; events: TaskPyEvent[] } {
  return MEM_PLATFORMS[s.platform].collect(s, warnings);
}

export function prepareSqliteStores(
  candidates: readonly MemSessionInfo[],
  warnings: MemWarning[],
): (() => void)[] {
  const seen = new Set<MemSourceKind>();
  const releases: (() => void)[] = [];
  for (const s of candidates) {
    if (seen.has(s.platform)) continue;
    seen.add(s.platform);
    const platform = MEM_PLATFORMS[s.platform];
    if (!platform.prepare || !platform.release) continue;
    platform.prepare(s.filePath, warnings);
    releases.push(platform.release);
  }
  return releases;
}

export function sessionKey(s: MemSessionInfo, id = s.id): string {
  return `${s.platform}:${id}`;
}

/** Build a parent → descendants index (transitively flattened) for sub-agent chains.
 * Non-Antigravity descendants must belong to the root's project/worktree family
 * so colliding session IDs across unrelated projects never cross-merge. */
function buildChildIndex(
  sessions: readonly MemSessionInfo[],
): Map<MemSessionInfo, MemSessionInfo[]> {
  const byParentKey = new Map<string, MemSessionInfo[]>();
  for (const s of sessions) {
    if (!s.parent_id) continue;
    const parent = sessionKey(s, s.parent_id);
    const list = byParentKey.get(parent) ?? [];
    list.push(s);
    byParentKey.set(parent, list);
  }
  const out = new Map<MemSessionInfo, MemSessionInfo[]>();
  if (byParentKey.size === 0) return out;

  const sameFamily = (child: MemSessionInfo, root: MemSessionInfo): boolean =>
    root.platform === "antigravity" || sameProjectFamily(child, root);

  for (const root of sessions) {
    const direct = byParentKey
      .get(sessionKey(root))
      ?.filter((c) => sameFamily(c, root));
    if (!direct?.length) continue;
    const stack = [...direct];
    const flat: MemSessionInfo[] = [];
    const visited = new Set<MemSessionInfo>([root]);
    while (stack.length) {
      const cur = stack.pop();
      if (!cur || visited.has(cur)) continue;
      visited.add(cur);
      flat.push(cur);
      for (const c of byParentKey.get(sessionKey(cur)) ?? []) {
        if (sameFamily(c, root)) stack.push(c);
      }
    }
    if (flat.length > 0) out.set(root, flat);
  }
  return out;
}

function searchSessionWithChildren(
  s: MemSessionInfo,
  kw: string,
  childIndex: Map<MemSessionInfo, MemSessionInfo[]>,
  warnings: MemWarning[],
): SearchHit {
  const children = childIndex.get(s) ?? [];
  if (children.length === 0) return searchSession(s, kw, warnings);
  const merged: DialogueTurn[] = [...extractDialogue(s, warnings)];
  for (const c of children) merged.push(...extractDialogue(c, warnings));
  return searchInDialogue(merged, kw);
}

/**
 * Resolve a session by project, platform, and full id. A truncated id may
 * prefix-match only when that prefix is unique inside `f.cwd`. It never
 * matches a session in another project. With no project scope only an exact
 * id matches, and more than one exact id in scope is left unresolved.
 */
export function findSessionWithPool(
  id: string,
  f: MemFilter,
  warnings: MemWarning[] = [],
): { session?: MemSessionInfo; pool: MemSessionInfo[] } {
  const needle = id.trim();
  if (!needle) return { pool: [] };
  const all = listAll(f, warnings, "lookup");
  const exact = all.filter(
    (s) => s.id === needle && sessionInProject(s, f.cwd),
  );
  if (exact.length === 1) return { session: exact[0], pool: all };
  if (exact.length > 1) {
    warnings.push({
      code: "ambiguous-session-id",
      message:
        `session id "${needle}" matches ${exact.length} sessions in this ` +
        "scope; pass the platform and use the full id.",
    });
    return { pool: all };
  }
  if (!f.cwd) return { pool: all };

  const prefixed = all.filter(
    (s) => s.id.startsWith(needle) && sessionInProject(s, f.cwd),
  );
  if (prefixed.length === 1) return { session: prefixed[0], pool: all };
  if (prefixed.length > 1) {
    warnings.push({
      code: "ambiguous-session-prefix",
      message:
        `session id prefix "${needle}" matches ${prefixed.length} sessions ` +
        "in this project; use the full id.",
    });
  }
  return { pool: all };
}

export function findSessionById(
  id: string,
  f: MemFilter,
  warnings: MemWarning[] = [],
): MemSessionInfo | undefined {
  return findSessionWithPool(id, f, warnings).session;
}

interface PhaseSlice {
  groups: MemDialogueGroup[];
  windows: MemExtractResult["windows"];
  totalTurns: number;
  warnings: MemWarning[];
}

/** Slice cleaned dialogue by phase. Platforms with `phaseSupported: false`
 * (OpenCode) degrade to "all turns + warning". */
function sliceMemPhase(
  s: MemSessionInfo,
  phase: MemPhase,
  warnings: MemWarning[] = [],
): PhaseSlice {
  const platform = MEM_PLATFORMS[s.platform];
  if (phase === "all" || !platform.phaseSupported) {
    if (phase !== "all" && !platform.phaseSupported) {
      warnings.push({
        code: `${s.platform}-phase-unsupported`,
        message:
          `--phase ${phase} on platform=${s.platform} is not yet supported; ` +
          `returning full dialogue.`,
      });
    }
    const turns = extractDialogue(s, warnings);
    return {
      groups: [{ label: null, turns }],
      windows: [],
      totalTurns: turns.length,
      warnings,
    };
  }

  const { turns, events } = collectTurnsAndEvents(s, warnings);
  const windows = buildBrainstormWindows(events, turns.length);

  if (phase === "brainstorm") {
    if (windows.length === 0) {
      warnings.push({
        code: "no-brainstorm-boundary",
        message: `no task.py create/start boundary found in session — returning full dialogue.`,
      });
      return {
        groups: [{ label: null, turns }],
        windows: [],
        totalTurns: turns.length,
        warnings,
      };
    }
    const groups = windows.map((w) => ({
      label: w.label,
      turns: turns.slice(w.startTurn, w.endTurn),
    }));
    return { groups, windows, totalTurns: turns.length, warnings };
  }

  // phase === "implement": all turns NOT inside any brainstorm window.
  if (windows.length === 0) {
    warnings.push({
      code: "no-brainstorm-boundary",
      message: `no task.py create/start boundary found in session — implement phase is empty.`,
    });
    return {
      groups: [{ label: null, turns: [] }],
      windows: [],
      totalTurns: turns.length,
      warnings,
    };
  }
  const covered = new Set<number>();
  for (const w of windows) {
    for (let i = w.startTurn; i < w.endTurn; i++) covered.add(i);
  }
  const implementTurns: DialogueTurn[] = [];
  for (let i = 0; i < turns.length; i++) {
    if (!covered.has(i)) {
      const t = turns[i];
      if (t) implementTurns.push(t);
    }
  }
  return {
    groups: [{ label: null, turns: implementTurns }],
    windows,
    totalTurns: turns.length,
    warnings,
  };
}

// ---------- public API ----------

/** List session metadata across every mem platform, sorted by recency and
 * capped at the filter's `limit` (default 50). */
export function listMemSessions(
  options?: ListMemSessionsOptions,
): MemSessionInfo[] {
  const warnings: MemWarning[] = [];
  const filter = resolveFilter(options?.filter);
  const sessions = listAll(filter, warnings);
  for (const warning of warnings) options?.onWarning?.(warning);
  return sessions.slice(0, filter.limit);
}

/** Multi-token AND grep over cleaned dialogue across all matching sessions,
 * ranked by weighted-density relevance. `matches` is capped at the filter's
 * `limit`; `totalMatches` is the full match count. */
export function searchMemSessions(
  options: SearchMemSessionsOptions,
): MemSearchResult {
  const f = resolveFilter(options.filter);
  const kw = options.keyword;
  const includeChildren = options.includeChildren === true;
  const warnings: MemWarning[] = [];

  const candidates = listAll(f, warnings);
  const candidateSet = new Set(candidates);
  const candidateIds = new Set(candidates.map((s) => sessionKey(s)));
  const childIndex = new Map<MemSessionInfo, MemSessionInfo[]>();
  if (includeChildren) {
    // Only fetch full Antigravity ancestry when a candidate's parent sits in
    // another workspace, preserving cwd-scoped discovery (e.g. Pi) and warnings.
    let graphNodes = candidates;
    if (
      f.cwd &&
      candidates.some(
        (s) =>
          s.platform === "antigravity" &&
          s.parent_id !== undefined &&
          !candidateIds.has(sessionKey(s, s.parent_id)),
      )
    ) {
      const seen = new Set(candidateIds);
      const agAll = listAll(
        { ...f, cwd: undefined, platform: "antigravity" },
        [],
      );
      graphNodes = [...candidates];
      for (const s of agAll) {
        const key = sessionKey(s);
        if (!seen.has(key)) {
          seen.add(key);
          graphNodes.push(s);
        }
      }
    }
    const rawChildIndex = buildChildIndex(graphNodes);
    for (const s of candidates) {
      const scoped = (rawChildIndex.get(s) ?? []).filter((c) =>
        candidateSet.has(c),
      );
      if (scoped.length > 0) childIndex.set(s, scoped);
    }
  }
  const absorbed = new Set<MemSessionInfo>();
  if (includeChildren) {
    const descendantSets = new Map<MemSessionInfo, Set<MemSessionInfo>>();
    for (const [session, kids] of childIndex) {
      descendantSets.set(session, new Set(kids));
    }
    // Pass 1: absorb strict descendants (reachable from an ancestor not in a cycle with them).
    for (const [parent, descSet] of descendantSets) {
      for (const desc of descSet) {
        if (!descendantSets.get(desc)?.has(parent)) {
          absorbed.add(desc);
        }
      }
    }
    // Pass 2: for any top-level cycle (e.g. A <-> B), keep the first root and absorb its peers.
    for (const s of candidates) {
      if (absorbed.has(s)) continue;
      for (const kid of childIndex.get(s) ?? []) {
        absorbed.add(kid);
      }
    }
  }

  const matches: MemSearchMatch[] = [];
  const releases = prepareSqliteStores(candidates, warnings);
  try {
    for (const s of candidates) {
      if (absorbed.has(s)) continue;
      const hit = includeChildren
        ? searchSessionWithChildren(s, kw, childIndex, warnings)
        : searchSession(s, kw, warnings);
      if (hit.count === 0) continue;
      matches.push({
        session: s,
        hit,
        score: relevanceScore(hit),
        descendantsMerged: childIndex.get(s)?.length ?? 0,
      });
    }
  } finally {
    for (const release of releases) release();
  }
  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.hit.count !== a.hit.count) return b.hit.count - a.hit.count;
    return (b.session.updated ?? b.session.created ?? "").localeCompare(
      a.session.updated ?? a.session.created ?? "",
    );
  });

  return {
    matches: matches.slice(0, f.limit),
    totalMatches: matches.length,
    warnings,
  };
}

/** Dump cleaned dialogue for one session, optionally sliced by brainstorm
 * phase and filtered by a multi-token AND `grep`. */
export function extractMemDialogue(
  options: ExtractMemDialogueOptions,
): MemExtractResult {
  const f = resolveFilter(options.filter);
  const phase: MemPhase = options.phase ?? "all";
  const warnings: MemWarning[] = [];
  const s = findSessionById(options.sessionId, f, warnings);
  if (!s) throw new MemSessionNotFoundError(options.sessionId, warnings);

  const slice = sliceMemPhase(s, phase, warnings);
  const tokens = grepTokens(options.grep);
  const filterTurns = (turns: DialogueTurn[]): DialogueTurn[] =>
    tokens.length
      ? turns.filter(
          (t) => t.kind !== "marker" && matchesGrepTokens(t.text, tokens),
        )
      : turns;

  const groups = slice.groups.map((g) => ({
    label: g.label,
    turns: filterTurns(g.turns),
  }));
  const flat = groups.flatMap((g) => g.turns);

  return {
    session: s,
    phase,
    windows: slice.windows,
    totalTurns: slice.totalTurns,
    groups,
    turns: flat,
    warnings: slice.warnings,
  };
}

// Re-exports needed by sibling orchestration modules.
export { extractDialogue, buildChildIndex };
