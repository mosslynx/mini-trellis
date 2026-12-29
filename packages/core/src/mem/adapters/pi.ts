/**
 * Persisted Pi Agent session reader.
 *
 * Layout: `~/.pi/agent/sessions/--<encoded-cwd>--/<timestamp>_<id>.jsonl`
 * for the default store, or direct `.jsonl` files under an env/settings
 * configured custom session directory. Entries form a tree via `id` / `parentId`;
 * extraction follows the whole active branch (last entry leaf).
 *
 * Compaction: Pi writes a `compaction` entry naming the first entry it kept.
 * That is Pi's context rule, not a record of what was said — every earlier
 * entry is still on the active path. Extraction keeps the full path and renders
 * the compaction entry as a boundary marker in place.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import {
  compactionBoundaryTurn,
  stripInjectionTags,
  isBootstrapTurn,
} from "../dialogue.js";
import { inRangeOverlap, sameProject } from "../filter.js";
import { readJsonl } from "../internal/jsonl.js";
import {
  OMP_AGENT_DIR,
  ompProjectDirFromCwd,
  ompSessionRoots,
  PI_AGENT_DIR,
  piProjectDirFromCwd,
  piSessionRoots,
  walkDir,
} from "../internal/paths.js";
import { parseTaskPyCommandsAll } from "../phase.js";
import { searchInDialogue } from "../search.js";
import type {
  DialogueRole,
  DialogueTurn,
  MemFilter,
  MemSessionInfo,
  MemWarning,
  SearchHit,
  TaskPyEvent,
} from "../types.js";

// ---------- loose external shapes ----------

interface PiContentBlock {
  type?: string;
  text?: string;
  thinking?: string;
  name?: unknown;
  arguments?: unknown;
  data?: unknown;
}

interface PiMessage {
  role?: string;
  content?: string | PiContentBlock[];
  command?: unknown;
  summary?: unknown;
  fromId?: unknown;
  timestamp?: unknown;
}

interface PiEntry {
  type?: string;
  version?: number;
  id?: string;
  parentId?: string | null;
  timestamp?: string;
  cwd?: string;
  title?: string;
  parentSession?: string;
  forkTrigger?: string;
  message?: PiMessage;
  summary?: string;
  firstKeptEntryId?: string;
  tokensBefore?: number;
  name?: string;
  content?: string | PiContentBlock[];
  customType?: string;
  display?: boolean;
  fromId?: string;
}

interface PiStoreConfig {
  platform: "pi" | "omp";
  defaultRoot: string;
  sessionRoots: (cwd?: string) => string[];
  projectDirFromCwd: (cwd: string) => string;
}

interface PiBuilt {
  turns: DialogueTurn[];
  events: TaskPyEvent[];
}

// ---------- list ----------

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Pi writes `type: "session"` on line 1; OMP v19 writes a `type: "title"`
 * slot on line 1 and `type: "session"` on line 2. Stop immediately after the
 * session header so unmatched multi-MB files are never fully read. */
function readPiHeader(filePath: string): {
  header?: PiEntry;
  slotTitle?: string;
} {
  let header: PiEntry | undefined;
  let slotTitle: string | undefined;
  let seen = 0;
  readJsonl<PiEntry>(filePath, (entry) => {
    seen++;
    if (entry.type === "title") {
      slotTitle = nonEmptyString(entry.title) ?? slotTitle;
      if (seen >= 2) return "stop";
      return;
    }
    if (entry.type === "session") {
      header = entry;
      return "stop";
    }
    return "stop";
  });
  return { header, slotTitle };
}

function normFileKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function listStoreSessions(
  config: PiStoreConfig,
  f: MemFilter,
  discoveryCwd?: string,
): MemSessionInfo[] {
  const records: {
    session: MemSessionInfo;
    parentSessionFile?: string;
  }[] = [];
  const fileToId = new Map<string, string | undefined>();
  for (const filePath of candidateFiles(config, f, discoveryCwd)) {
    const { header, slotTitle } = readPiHeader(filePath);
    if (!header) continue;

    const headerId = nonEmptyString(header.id);
    const id = headerId ?? idFromFile(filePath);
    fileToId.set(normFileKey(filePath), headerId);
    const cwd = typeof header.cwd === "string" ? header.cwd : undefined;
    if (f.cwd && !sameProject(cwd, f.cwd)) continue;

    let title: string | undefined = slotTitle ?? nonEmptyString(header.title);
    let lastActivityMs: number | undefined;
    readJsonl<PiEntry>(filePath, (entry) => {
      if (entry.type === "session_info") {
        title = nonEmptyString(entry.name);
        return;
      }
      if (entry.type === "title_change") {
        title = nonEmptyString(entry.title) ?? nonEmptyString(entry.name) ?? title;
        return;
      }
      if (entry.type === "title") {
        const next = nonEmptyString(entry.title);
        if (next) title = next;
        return;
      }
      if (entry.type !== "message") return;
      const role = entry.message?.role;
      if (role !== "user" && role !== "assistant") return;
      const activityMs =
        timestampMs(entry.message?.timestamp) ?? timestampMs(entry.timestamp);
      if (activityMs !== undefined)
        lastActivityMs = Math.max(lastActivityMs ?? 0, activityMs);
    });

    let updated: string | undefined;
    try {
      updated =
        lastActivityMs !== undefined
          ? new Date(lastActivityMs).toISOString()
          : fs.statSync(filePath).mtime.toISOString();
    } catch {
      updated =
        lastActivityMs !== undefined
          ? new Date(lastActivityMs).toISOString()
          : undefined;
    }
    const created =
      typeof header.timestamp === "string" ? header.timestamp : undefined;
    if (!inRangeOverlap(created, updated, f)) continue;

    const parentSessionFile =
      header.forkTrigger === "task" && typeof header.parentSession === "string"
        ? header.parentSession
        : undefined;

    records.push({
      session: {
        platform: config.platform,
        id,
        title,
        cwd,
        created,
        updated,
        filePath,
      },
      parentSessionFile,
    });
  }

  for (const { session, parentSessionFile } of records) {
    if (!parentSessionFile) continue;
    const key = normFileKey(parentSessionFile);
    let parentId: string | undefined;
    if (fileToId.has(key)) {
      parentId = fileToId.get(key);
    } else {
      // Only link when the referenced parent session file actually exists and
      // declares an explicit header id so filename stems never cross-link.
      if (fs.existsSync(parentSessionFile)) {
        parentId = nonEmptyString(readPiHeader(parentSessionFile).header?.id);
      }
      fileToId.set(key, parentId);
    }
    if (parentId && parentId !== session.id) session.parent_id = parentId;
  }

  return records.map((r) => r.session);
}

export function piListSessions(
  f: MemFilter,
  discoveryCwd?: string,
): MemSessionInfo[] {
  return listStoreSessions(
    {
      platform: "pi",
      defaultRoot: path.join(PI_AGENT_DIR, "sessions"),
      sessionRoots: piSessionRoots,
      projectDirFromCwd: piProjectDirFromCwd,
    },
    f,
    discoveryCwd,
  );
}

export function ompListSessions(
  f: MemFilter,
  discoveryCwd?: string,
): MemSessionInfo[] {
  return listStoreSessions(
    {
      platform: "omp",
      defaultRoot: path.join(OMP_AGENT_DIR, "sessions"),
      sessionRoots: ompSessionRoots,
      projectDirFromCwd: ompProjectDirFromCwd,
    },
    f,
    discoveryCwd,
  );
}

function matchingBucketDirs(
  root: string,
  cwd: string,
  projectDirFromCwd: (dir: string) => string,
): string[] | undefined {
  const bases = new Set<string>([path.basename(projectDirFromCwd(cwd))]);
  try {
    const real = fs.realpathSync(path.resolve(cwd));
    bases.add(path.basename(projectDirFromCwd(real)));
  } catch {
    // Non-existent target dir: lexical bucket name is sufficient.
  }
  if (bases.has("-")) return undefined;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const fold = (s: string): string =>
    process.platform === "win32" ? s.toLowerCase() : s;
  const matchers = [...bases].map((base) => {
    const folded = fold(base);
    if (folded.endsWith("--")) {
      const prefix = `${folded.slice(0, -2)}-`;
      return (name: string): boolean => {
        const fName = fold(name);
        return (
          fName === folded || (fName.startsWith(prefix) && fName.endsWith("--"))
        );
      };
    }
    const prefix = `${folded}-`;
    return (name: string): boolean => {
      const fName = fold(name);
      return fName === folded || fName.startsWith(prefix);
    };
  });

  const dirs: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (matchers.some((fn) => fn(entry.name))) {
      dirs.push(path.join(root, entry.name));
    }
  }
  return dirs.length > 0 ? dirs : undefined;
}

function candidateFiles(
  config: PiStoreConfig,
  f: MemFilter,
  discoveryCwd?: string,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  const pushJsonlFiles = (root: string): void => {
    if (!fs.existsSync(root)) return;
    for (const file of walkDir(root)) {
      if (!file.endsWith(".jsonl")) continue;
      const normalized = normFileKey(file);
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      out.push(file);
    }
  };

  for (const root of config.sessionRoots(f.cwd ?? discoveryCwd)) {
    if (f.cwd && path.resolve(root) === path.resolve(config.defaultRoot)) {
      // Include both the checkout root bucket and any subdirectory buckets
      // (e.g. `-ws` and `-ws-sub`), then let `sameProject` decide membership.
      const buckets = matchingBucketDirs(root, f.cwd, config.projectDirFromCwd);
      if (buckets) {
        for (const dir of buckets) pushJsonlFiles(dir);
      } else {
        pushJsonlFiles(root);
      }
    } else {
      pushJsonlFiles(root);
    }
  }
  return out;
}

function idFromFile(filePath: string): string {
  const base = path.posix.basename(filePath.replace(/\\/g, "/"), ".jsonl");
  const underscore = base.indexOf("_");
  return underscore === -1 ? base : base.slice(underscore + 1);
}

function timestampMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return undefined;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? undefined : ms;
}

// ---------- extract/search/phase ----------

export function piExtractDialogue(
  s: MemSessionInfo,
  warnings?: MemWarning[],
): DialogueTurn[] {
  return buildPiTurnsAndEvents(s, warnings).turns;
}

export function piSearch(
  s: MemSessionInfo,
  kw: string,
  warnings?: MemWarning[],
): SearchHit {
  return searchInDialogue(piExtractDialogue(s, warnings), kw);
}

export function collectPiTurnsAndEvents(
  s: MemSessionInfo,
  warnings?: MemWarning[],
): PiBuilt {
  return buildPiTurnsAndEvents(s, warnings);
}

function buildPiTurnsAndEvents(
  s: MemSessionInfo,
  warnings?: MemWarning[],
): PiBuilt {
  const activePath = piActivePath(s.filePath, warnings);
  const turns: DialogueTurn[] = [];
  const events: TaskPyEvent[] = [];

  for (const entry of activePath) {
    collectTaskEvents(entry, turns.length, events);
    const turn = turnFromEntry(entry);
    if (turn) turns.push(turn);
  }

  return { turns, events };
}

/** Walk parent links back from the last entry — the branch the session ended
 * on, in chronological order. No compaction truncation: a `compaction` entry is
 * Pi's context rule, and the entries it excluded are still on this path. */
function piActivePath(
  filePath: string,
  warnings?: MemWarning[],
): PiEntry[] {
  const entries: PiEntry[] = [];
  readJsonl<PiEntry>(filePath, (entry) => {
    if (entry.type === "session" || entry.type === "title") return;
    if (typeof entry.id !== "string") return;
    entries.push(entry);
  }, warnings);
  if (entries.length === 0) return [];

  const byId = new Map<string, PiEntry>();
  for (const entry of entries) {
    if (typeof entry.id === "string") byId.set(entry.id, entry);
  }

  const leaf = entries[entries.length - 1];
  if (!leaf) return [];
  const activePath: PiEntry[] = [];
  let current: PiEntry | undefined = leaf;
  const seen = new Set<string>();
  while (current) {
    if (typeof current.id !== "string" || seen.has(current.id)) break;
    seen.add(current.id);
    activePath.unshift(current);
    current =
      typeof current.parentId === "string"
        ? byId.get(current.parentId)
        : undefined;
  }
  return activePath;
}

function turnFromEntry(entry: PiEntry): DialogueTurn | null {
  if (entry.type === "compaction") {
    return compactionBoundary(entry.summary);
  }
  if (entry.type === "branch_summary") {
    return syntheticTurn("[branch summary]", entry.summary);
  }
  if (entry.type === "custom_message") {
    return buildTurn("user", entry.content);
  }
  if (entry.type !== "message") return null;

  const msg = entry.message;
  if (!msg) return null;
  switch (msg.role) {
    case "user":
      return buildTurn("user", msg.content);
    case "assistant":
      return buildTurn("assistant", msg.content);
    case "custom":
      return buildTurn("user", msg.content);
    case "branchSummary":
      return syntheticTurn("[branch summary]", msg.summary);
    case "compactionSummary":
      return compactionBoundary(msg.summary);
    default:
      return null;
  }
}

function compactionBoundary(raw: unknown): DialogueTurn {
  const summary = typeof raw === "string" ? stripInjectionTags(raw) : "";
  return compactionBoundaryTurn(
    "context compacted here; the turns above stayed on the active branch",
    summary,
  );
}

function syntheticTurn(prefix: string, raw: unknown): DialogueTurn | null {
  if (typeof raw !== "string") return null;
  const text = stripInjectionTags(raw);
  if (!text) return null;
  return { role: "user", text: `${prefix}\n${text}` };
}

function buildTurn(
  role: DialogueRole,
  content: string | PiContentBlock[] | undefined,
): DialogueTurn | null {
  const parts: string[] = [];
  let totalRaw = 0;

  if (typeof content === "string") {
    totalRaw = content.length;
    const cleaned = stripInjectionTags(content);
    if (cleaned) parts.push(cleaned);
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (block.type !== "text" || typeof block.text !== "string") continue;
      totalRaw += block.text.length;
      const cleaned = stripInjectionTags(block.text);
      if (cleaned) parts.push(cleaned);
    }
  }

  if (parts.length === 0) return null;
  const merged = parts.join("\n\n");
  if (isBootstrapTurn(merged, totalRaw)) return null;
  return { role, text: merged };
}

function collectTaskEvents(
  entry: PiEntry,
  turnIndex: number,
  events: TaskPyEvent[],
): void {
  if (entry.type !== "message") return;
  const msg = entry.message;
  if (!msg) return;

  if (msg.role === "bashExecution" && typeof msg.command === "string") {
    pushTaskEvents(msg.command, entry.timestamp, turnIndex, events);
    return;
  }

  if (msg.role !== "assistant" || !Array.isArray(msg.content)) return;
  for (const block of msg.content) {
    if (block.type !== "toolCall") continue;
    if (typeof block.name !== "string") continue;
    const toolName = block.name.toLowerCase();
    if (toolName !== "bash" && toolName !== "shell") continue;
    const args = block.arguments;
    if (!args || typeof args !== "object" || Array.isArray(args)) continue;
    const command = (args as { command?: unknown }).command;
    if (typeof command !== "string") continue;
    pushTaskEvents(command, entry.timestamp, turnIndex, events);
  }
}

function pushTaskEvents(
  command: string,
  timestamp: string | undefined,
  turnIndex: number,
  events: TaskPyEvent[],
): void {
  const parsedAll = parseTaskPyCommandsAll(command);
  for (const parsed of parsedAll) {
    const ev: TaskPyEvent = {
      action: parsed.action,
      timestamp: timestamp ?? "",
      turnIndex,
      ...(parsed.action === "create"
        ? { slug: parsed.slug }
        : { taskDir: parsed.taskDir }),
    };
    events.push(ev);
  }
}
