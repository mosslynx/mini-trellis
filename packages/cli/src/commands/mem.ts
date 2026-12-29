/**
 * mem.ts — CLI wrapper over `mini-trellis-core/mem`.
 *
 * The reusable retrieval / context-extraction logic lives in core; this file
 * owns only CLI concerns: argument parsing, terminal rendering, warning
 * presentation, and process exit behavior.
 *
 * Commands:
 *   list                          list sessions (default if no command)
 *   search <keyword>              find sessions whose contents match keyword
 *   context <session-id>          drill-down: top-N hit turns + surrounding context
 *   extract <session-id>          dump cleaned dialogue (use --grep KW to filter turns)
 *   projects                      list active project cwds (AI-routing entry point)
 *   recall <query>                unified lookup over project docs and dialogue
 *   read <ref...>                 expand refs returned by recall
 *
 * Run `mini-trellis mem help` for the full flag reference.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { resolveProjectInstallation } from "../utils/managed-paths.js";
import { selectedState } from "./task.js";

import {
  checkKnowledge,
  extractMemDialogue,
  listMemProjects,
  listMemSessions,
  MEM_SOURCE_KINDS,
  MemSessionNotFoundError,
  readMemContext,
  readMemRefs,
  recallMem,
  searchMemSessions,
  summarizeWarnings,
} from "mini-trellis-core/mem";
import type {
  MemFilter,
  MemPhase,
  MemSessionInfo,
  MemSourceFilter,
  MemSourceKind,
  RecallReadResult,
  RecallResult,
} from "mini-trellis-core/mem";

// ---------- argv ----------

export interface Argv {
  cmd: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

export function parseArgv(argv: readonly string[]): Argv {
  const cmd = argv[0] ?? "list";
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === undefined) continue;
    if (a.startsWith("--")) {
      if (/^--(source|path)=/.test(a)) {
        const eq = a.indexOf("=");
        flags[a.slice(2, eq)] = a.slice(eq + 1);
        continue;
      }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (key !== "successor" && next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { cmd, positional, flags };
}

const VALID_PLATFORMS: readonly string[] = [...MEM_SOURCE_KINDS, "all"];
const PLATFORM_HELP = VALID_PLATFORMS.join("|");

/** Translate parsed CLI flags into a core `MemFilter`. Validation failures
 * exit the process — core never sees raw CLI flags. */
export function buildFilter(flags: Argv["flags"]): MemFilter {
  const platformRaw =
    typeof flags.platform === "string" ? flags.platform : "all";
  if (!VALID_PLATFORMS.includes(platformRaw))
    die(`unknown platform: ${platformRaw}`);
  const platform = platformRaw as MemSourceFilter;

  const sinceRaw = flags.since;
  const since = typeof sinceRaw === "string" ? new Date(sinceRaw) : undefined;
  if (since && Number.isNaN(+since)) die(`bad --since: ${String(sinceRaw)}`);

  const untilRaw = flags.until;
  const until =
    typeof untilRaw === "string"
      ? new Date(`${untilRaw}T23:59:59.999Z`)
      : undefined;
  if (until && Number.isNaN(+until)) die(`bad --until: ${String(untilRaw)}`);

  const cwd = flags.global
    ? undefined
    : path.resolve(typeof flags.cwd === "string" ? flags.cwd : process.cwd());

  const limit = parseOptionalNumberFlag(flags.limit, "--limit", 50);

  return { platform, since, until, cwd, limit };
}

function parseOptionalNumberFlag(
  raw: string | boolean | undefined,
  name: string,
  fallback: number,
): number {
  if (raw === undefined || raw === false) return fallback;
  if (typeof raw !== "string") die(`${name} requires a number`);
  const value = Number(raw);
  if (!Number.isFinite(value)) die(`bad ${name}: ${raw}`);
  return value;
}

function die(msg: string): never {
  console.error(`error: ${msg}`);
  process.exit(2);
}

// ---------- formatting ----------

const HOME = os.homedir();

export function shortDate(iso?: string): string {
  if (!iso) return "         ";
  return iso.slice(0, 16).replace("T", " ");
}

export function shortPath(p?: string): string {
  if (!p) return "(no cwd)";
  return p.replace(HOME, "~");
}

function printSessions(rows: readonly MemSessionInfo[]): void {
  if (rows.length === 0) {
    console.log("(no sessions)");
    return;
  }
  for (const s of rows) {
    const id = s.id.length > 12 ? s.id.slice(0, 12) : s.id.padEnd(12);
    const parentTag = s.parent_id
      ? `  ↳ child of ${s.parent_id.slice(0, 12)}`
      : "";
    console.log(
      `[${s.platform.padEnd(8)}] ${shortDate(s.updated ?? s.created)}  ${id}  ${shortPath(s.cwd)}` +
        (s.title ? `  — ${s.title}` : "") +
        parentTag,
    );
  }
}

// ---------- commands ----------

function printWarnings(
  warnings: readonly { message: string }[] | undefined,
): void {
  for (const warning of warnings ?? []) {
    console.error(`warning: ${warning.message}`);
  }
}

function cmdList(argv: Argv): void {
  const f = buildFilter(argv.flags);
  const warnings: { message: string }[] = [];
  const rows = listMemSessions({
    filter: f,
    onWarning: (warning) => warnings.push(warning),
  });
  printWarnings(warnings);
  if (argv.flags.json) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  console.log(
    `scope: ${f.cwd ? `project=${shortPath(f.cwd)}` : "global"}  platform=${f.platform}` +
      (f.since ? `  since=${f.since.toISOString().slice(0, 10)}` : "") +
      (f.until ? `  until=${f.until.toISOString().slice(0, 10)}` : ""),
  );
  printSessions(rows);
  console.log(`\n${rows.length} session(s)`);
}

function cmdSearch(argv: Argv): void {
  const kw = argv.positional[0];
  if (!kw) die("usage: search <keyword>");
  const f = buildFilter(argv.flags);
  const includeChildren = argv.flags["include-children"] === true;
  const result = searchMemSessions({
    keyword: kw,
    filter: f,
    includeChildren,
  });
  printWarnings(result.warnings);
  const top = result.matches;

  if (argv.flags.json) {
    console.log(
      JSON.stringify(
        top.map((m) => ({
          session: m.session,
          score: Number(m.score.toFixed(4)),
          hit_count: m.hit.count,
          user_count: m.hit.userCount,
          asst_count: m.hit.asstCount,
          total_turns: m.hit.totalTurns,
          descendants_merged: includeChildren ? m.descendantsMerged : 0,
          excerpts: m.hit.excerpts,
        })),
        null,
        2,
      ),
    );
    return;
  }
  console.log(
    `scope: ${f.cwd ? `project=${shortPath(f.cwd)}` : "global"}  keyword="${kw}"  platform=${f.platform}` +
      (includeChildren ? `  include-children=on` : ""),
  );
  if (top.length === 0) {
    console.log("(no matches)");
    return;
  }
  for (const m of top) {
    const s = m.session;
    const idShort = s.id.slice(0, 12);
    const score = m.score.toFixed(3);
    const childTag =
      includeChildren && m.descendantsMerged > 0
        ? `  +${m.descendantsMerged} child`
        : "";
    console.log(
      `\n[${s.platform.padEnd(8)}] ${shortDate(s.updated ?? s.created)}  ${idShort}  ${shortPath(s.cwd)}` +
        `  score=${score}  hits=${m.hit.count} (u=${m.hit.userCount},a=${m.hit.asstCount})  turns=${m.hit.totalTurns}${childTag}` +
        (s.title ? `  — ${s.title}` : ""),
    );
    for (const ex of m.hit.excerpts) {
      console.log(`    [${ex.role}] ${ex.snippet}`);
    }
  }
  console.log(
    `\n${top.length} session(s)${result.totalMatches > top.length ? ` (of ${result.totalMatches})` : ""}`,
  );
}

function cmdProjects(argv: Argv): void {
  // Distinct cwds across all platforms with last-active timestamp + per-platform
  // session counts. AI calls this first to learn which project paths have
  // recent activity, then picks one for `--cwd` in a follow-up `search`.
  const f = buildFilter({ ...argv.flags, global: true });
  const warnings: { message: string }[] = [];
  const rows = listMemProjects({
    filter: f,
    onWarning: (warning) => warnings.push(warning),
  });
  printWarnings(warnings);
  const limit = parseOptionalNumberFlag(argv.flags.limit, "--limit", 30);
  const top = rows.slice(0, limit);

  if (argv.flags.json) {
    console.log(JSON.stringify(top, null, 2));
    return;
  }
  console.log(
    `active projects` +
      (f.since ? `  since=${f.since.toISOString().slice(0, 10)}` : "") +
      (f.until ? `  until=${f.until.toISOString().slice(0, 10)}` : ""),
  );
  if (top.length === 0) {
    console.log("(none)");
    return;
  }
  for (const r of top) {
    const parts = (Object.entries(r.by_platform) as [MemSourceKind, number][])
      .filter(([, n]) => n > 0)
      .map(([p, n]) => `${p}:${n}`)
      .join(" ");
    console.log(
      `${shortDate(r.last_active)}  sessions=${r.sessions.toString().padStart(3)} (${parts})  ${shortPath(r.cwd)}`,
    );
  }
  console.log(
    `\n${top.length} project(s)${rows.length > top.length ? ` (of ${rows.length})` : ""}`,
  );
}

function isRecallResult(
  value: RecallResult | RecallReadResult,
): value is RecallResult {
  return "hits" in value;
}

function fitTrimmed<T>(
  sourceLength: number,
  maxChars: number,
  build: (len: number) => T,
  render: (value: T) => string,
): { value: T; output: string } | null {
  if (sourceLength < 2) return null;
  let lo = 1;
  let hi = sourceLength - 1;
  let best: { value: T; output: string } | null = null;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const value = build(mid);
    const output = render(value);
    if (output.length + 1 <= maxChars) {
      best = { value, output };
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

/** Fit a single fetched result within `maxChars` in-memory without re-running `load()`. */
export function fitMemoryOutput<T extends RecallResult | RecallReadResult>(
  result: T,
  maxChars: number,
  render: (value: T) => string,
): string | null {
  const renderAny = (value: RecallResult | RecallReadResult): string =>
    render(value as T);
  let current: RecallResult | RecallReadResult = result;
  let output = renderAny(current);
  if (output.length + 1 <= maxChars) return output;

  if (current.warnings.length > 1) {
    const summarized = summarizeWarnings(current.warnings);
    current = { ...current, warnings: summarized };
    output = renderAny(current);
    if (output.length + 1 <= maxChars) return output;
    if (summarized.length > 1) {
      current = {
        ...current,
        warnings: [
          {
            code: summarized[0].code,
            message: `${result.warnings.length} warnings. See stderr for details.`,
          },
        ],
      };
      output = renderAny(current);
      if (output.length + 1 <= maxChars) return output;
    }
  }

  if (isRecallResult(current)) {
    let recall: RecallResult = current;
    const hits = recall.hits.slice();
    while (hits.length > 1 && output.length + 1 > maxChars) {
      hits.pop();
      const { next: _dropped, ...rest } = recall;
      recall = { ...rest, hits, truncated: true };
      output = renderAny(recall);
    }
    if (
      hits.length === 1 &&
      output.length + 1 > maxChars &&
      recall.next !== undefined
    ) {
      const { next: _dropped, ...rest } = recall;
      const withoutNext: RecallResult = { ...rest, truncated: true };
      const withoutNextOutput = renderAny(withoutNext);
      if (withoutNextOutput.length + 1 <= maxChars) {
        recall = withoutNext;
        output = withoutNextOutput;
      }
    }
    if (hits.length === 1 && output.length + 1 > maxChars) {
      const { next: _dropped, ...rest } = recall;
      const first = hits[0];
      const fitted = fitTrimmed<RecallResult>(
        first.excerpt.length,
        maxChars,
        (len) => ({
          ...rest,
          hits: [
            {
              ...first,
              excerpt: `${first.excerpt.slice(0, len)}…`,
              excerptTruncated: true,
            },
          ],
          truncated: true,
        }),
        renderAny,
      );
      if (fitted) {
        recall = fitted.value;
        output = fitted.output;
      }
    }
    if (hits.length === 1 && output.length + 1 > maxChars) {
      const { next: _dropped, ...rest } = recall;
      recall = { ...rest, hits: [], truncated: true };
      output = renderAny(recall);
    }
  } else {
    let readResult: RecallReadResult = current;
    const reads = readResult.reads.slice();
    while (reads.length > 1 && output.length + 1 > maxChars) {
      reads.pop();
      readResult = {
        ...readResult,
        reads,
        truncated: true,
        unreadFrom: reads.length,
      };
      output = renderAny(readResult);
    }
    if (
      reads.length === 1 &&
      output.length + 1 > maxChars &&
      reads[0].next !== undefined
    ) {
      const { next: _dropped, ...firstWithoutNext } = reads[0];
      const withoutNext: RecallReadResult = {
        ...readResult,
        reads: [firstWithoutNext],
        truncated: true,
      };
      const withoutNextOutput = renderAny(withoutNext);
      if (withoutNextOutput.length + 1 <= maxChars) {
        readResult = withoutNext;
        output = withoutNextOutput;
      }
    }
    if (reads.length === 1 && output.length + 1 > maxChars) {
      const base = readResult;
      const { next: _dropped, ...firstWithoutNext } = reads[0];
      const fitted = fitTrimmed<RecallReadResult>(
        firstWithoutNext.text.length,
        maxChars,
        (len) => ({
          ...base,
          reads: [
            {
              ...firstWithoutNext,
              text: `${firstWithoutNext.text.slice(0, len)}…`,
              truncated: true,
            },
          ],
          truncated: true,
        }),
        renderAny,
      );
      if (fitted) {
        readResult = fitted.value;
        output = fitted.output;
      }
    }
    if (reads.length === 1 && output.length + 1 > maxChars) {
      readResult = {
        ...readResult,
        reads: [],
        truncated: true,
        unreadFrom: 0,
      };
      output = renderAny(readResult);
    }
  }

  return output.length + 1 <= maxChars ? output : null;
}

function printMemoryResult<T extends RecallResult | RecallReadResult>(
  maxChars: number,
  load: (budget: number) => T,
  render: (value: T) => string,
): void {
  const result = load(Math.max(0, maxChars - 1));
  printWarnings(result.warnings);
  const output = fitMemoryOutput(result, maxChars, render);
  if (output === null) {
    die("output budget cannot fit status; increase --max-chars");
  }
  console.log(output);
}

function continuationFlag(argv: Argv): string | undefined {
  const token = argv.flags.continue;
  if (token === undefined) return;
  if (typeof token !== "string" || !token)
    die("--continue expects the next token");
  return token;
}

function cmdCheck(argv: Argv): void {
  const {
    cwd = process.cwd(),
    path: scope,
    hygiene: hygieneFlag,
    "t3-discussion": t3DiscussionFlag,
  } = argv.flags;
  if (
    argv.positional.length ||
    typeof cwd !== "string" ||
    (scope !== undefined && typeof scope !== "string") ||
    (hygieneFlag !== undefined && hygieneFlag !== true) ||
    (t3DiscussionFlag !== undefined && t3DiscussionFlag !== true) ||
    (argv.flags.json !== undefined && argv.flags.json !== true) ||
    Object.keys(argv.flags).some(
      (k) => !["json", "path", "cwd", "hygiene", "t3-discussion"].includes(k),
    )
  )
    die(
      "usage: mem check [--cwd DIR] [--path PATH] [--hygiene] [--t3-discussion] [--json]",
    );
  const installation = resolveProjectInstallation(cwd);
  if (installation.kind === "corrupt") {
    die(installation.detail);
  }
  const hygiene =
    hygieneFlag === true ||
    t3DiscussionFlag === true ||
    installation.kind === "t3-discussion";
  const report = hygiene
    ? checkKnowledge(cwd, scope, { hygiene: true })
    : checkKnowledge(cwd, scope);
  if (argv.flags.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(
    `${report.counts.documents} documents, ${report.issues.length} findings${report.incomplete ? " (incomplete)" : ""}`,
  );
  for (const item of report.issues)
    console.log(
      `[${item.kind}] ${item.path}${item.line ? ":" + item.line : ""} — ${item.detail}${item.related ? " (" + item.related + ")" : ""}`,
    );
  printWarnings(report.warnings);
}

function cmdRecall(argv: Argv): void {
  const documentsOnly = argv.cmd === "docs";
  const source = argv.flags.source ?? (documentsOnly ? "docs" : "all");
  if (source !== "docs" && source !== "history" && source !== "all")
    die("--source requires docs, history or all");
  if (documentsOnly && source !== "docs")
    die("mem docs only supports --source docs");
  if (source === "history" && argv.flags.path !== undefined)
    die("--source history cannot be combined with --path");
  if (
    argv.flags.path !== undefined &&
    (typeof argv.flags.path !== "string" || !argv.flags.path.trim())
  )
    die("--path requires a project-relative file or directory");
  const query = argv.positional.join(" ");
  if (!query) die("usage: recall <query>");
  const cwd =
    typeof argv.flags.cwd === "string" ? argv.flags.cwd : process.cwd();
  const limit = parseOptionalNumberFlag(argv.flags.limit, "--limit", 3);
  const maxChars = parseOptionalNumberFlag(
    argv.flags["max-chars"],
    "--max-chars",
    3000,
  );
  const platform = buildFilter(argv.flags).platform;
  if (argv.flags.global)
    die("recall is project-scoped; use --cwd to select a project");
  if (argv.flags.successor)
    die("--successor is for read with one document ref");
  const continuation = continuationFlag(argv);
  let preferredPaths: string[] | undefined;
  if (source !== "history" && argv.flags.path === undefined) {
    try {
      const installation = resolveProjectInstallation(cwd);
      const root = installation.root;
      if (
        installation.kind !== "t3-discussion" &&
        installation.kind !== "corrupt" &&
        (fs.existsSync(path.join(root, ".trellis", "tasks")) ||
          fs.existsSync(
            path.join(root, ".trellis", ".runtime", "plan-sessions"),
          ) ||
          fs.existsSync(
            path.join(root, ".trellis", "scripts", "task_record.py"),
          ))
      ) {
        preferredPaths = selectedState(root)?.references;
      }
    } catch {
      /* A broken selection must not block independent document lookup. */
    }
  }
  printMemoryResult(
    maxChars,
    (budget) =>
      recallMem({
        preferredPaths,
        source,
        currentOnly: documentsOnly,
        path: typeof argv.flags.path === "string" ? argv.flags.path : undefined,
        query,
        cwd,
        limit,
        maxChars: budget,
        includeStatus: true,
        platform,
        continuation,
      }),
    (value) => {
      if (argv.flags.json) return JSON.stringify(value);
      const lines: string[] = [];
      if (source === "all" && argv.flags.path)
        lines.push(
          "(--path limits documents only. Project dialogue is included.)",
        );
      if (value.incomplete)
        lines.push(`(${value.source} scan incomplete — see warnings)`);
      if (value.warnings.some((w) => w.kind === "history-gap"))
        lines.push("(history has missing content — see warnings)");
      if (value.next)
        lines.push(`Continue this query with --continue ${value.next}`);
      if (value.warnings.some((w) => w.code === "recall-page-invalid"))
        lines.push(
          "(search changed or token invalid. Recall again without --continue)",
        );
      else if (!value.hits.length)
        lines.push(
          value.totalHits
            ? "(increase --limit or --max-chars to fit a citation)"
            : value.incomplete
              ? "(no matches in the scanned sources)"
              : "(no matches)",
        );
      for (const hit of value.hits) {
        const where = hit.path
          ? `${hit.path}${hit.line ? `:${hit.line}` : ""}`
          : `${hit.sourceKind}:${hit.sessionId}`;
        const lineage =
          hit.status === "superseded"
            ? hit.supersededBy
              ? `  superseded → ${hit.supersededBy}`
              : "  superseded"
            : hit.status
              ? `  ${hit.status}`
              : "";
        const fault = hit.lineageFault ? `  lineage ${hit.lineageFault}` : "";
        lines.push(
          `\n[${hit.journal ? "journal" : hit.sourceKind}] ${where}${hit.section ? `  § ${hit.section}` : ""}  ${hit.strength}${lineage}${fault}`,
        );
        if (hit.relatedTo) lines.push(`  links to ${hit.relatedTo}`);
        if (hit.omittedTerms)
          lines.push(`  ${hit.omittedTerms} matched term(s) omitted.`);
        if (hit.excerptTruncated)
          lines.push("  Partial excerpt. Use mem read with this ref.");
        if (hit.successorExcerpt)
          lines.push(`  successor: ${hit.successorExcerpt}`);
        if (hit.successorExcerptOmitted)
          lines.push(
            "  Open the replacement file with mem read <ref> --successor.",
          );
        lines.push(`  ref: ${hit.ref}`, `  ${hit.excerpt}`);
      }
      lines.push(
        `\n${value.hits.length} hit(s)${value.totalHits > value.hits.length ? ` of ${value.totalHits}` : ""}`,
      );
      const output = lines.join("\n");
      const hint =
        "\nTry a project term, identifier, or wording used in the source.";
      return !value.totalHits && output.length + hint.length + 1 <= maxChars
        ? output + hint
        : output;
    },
  );
}

function cmdRead(argv: Argv): void {
  const refs = argv.positional;
  if (!refs.length) die("usage: read <ref...>");
  const cwd =
    typeof argv.flags.cwd === "string" ? argv.flags.cwd : process.cwd();
  const maxChars = parseOptionalNumberFlag(
    argv.flags["max-chars"],
    "--max-chars",
    4000,
  );
  const continuation = continuationFlag(argv);
  const successor = argv.flags.successor === true;
  if (
    (successor && continuation) ||
    ((successor || continuation) && refs.length !== 1)
  )
    die("use --continue or --successor with one document ref");
  printMemoryResult(
    maxChars,
    (budget) =>
      readMemRefs({
        refs,
        cwd,
        maxChars: budget,
        includeStatus: true,
        continuation,
        successor,
      }),
    (value) => {
      if (argv.flags.json) return JSON.stringify(value);
      const lines = value.truncated
        ? ["(read output truncated by budget)"]
        : [];
      if (value.unreadFrom !== undefined) {
        lines.push(
          value.unreadFrom === 0
            ? "Increase --max-chars to fit the first unread ref."
            : `Read the remaining refs starting at argument ${value.unreadFrom + 1}.`,
        );
      }
      for (const read of value.reads) {
        const hint =
          read.status === "superseded"
            ? read.supersededBy
              ? `superseded by: ${read.supersededBy}`
              : "superseded"
            : read.status;
        const fault = read.lineageFault
          ? `lineage ${read.lineageFault}`
          : undefined;
        lines.push(
          `\n--- ${read.ref}${read.changed ? " (changed)" : ""}`,
          ...(hint ? [hint] : []),
          ...(fault ? [fault] : []),
          ...(read.line
            ? [
                read.offset === undefined
                  ? `Partial source. Continue at ${read.path}:${read.line}`
                  : `${read.path}:${read.line} (offset ${read.offset})`,
              ]
            : read.path
              ? [read.path]
              : []),
          ...(read.next
            ? [`Read this ref again with --continue ${read.next}`]
            : []),
          read.text,
        );
      }
      return lines.join("\n");
    },
  );
}

function cmdContext(argv: Argv): void {
  // Drill-down step 2 in the search workflow: `search <kw>` picks a session,
  // then `context <id> --grep <kw>` returns top-N hit turns with surrounding
  // context, token-budgeted for AI consumption. Without --grep: turns just
  // before the latest compaction boundary, or the session opening if none.
  const id = argv.positional[0];
  if (!id)
    die("usage: context <session-id> [--grep KW] [--turns N] [--around M]");
  const f = buildFilter(argv.flags);

  const grepRaw = argv.flags.grep;
  const grep = typeof grepRaw === "string" ? grepRaw : undefined;
  if (grep?.split(/\s+/).filter(Boolean).length === 0)
    die("--grep requires non-empty value");
  const nTurns = parseOptionalNumberFlag(argv.flags.turns, "--turns", 3);
  const around = parseOptionalNumberFlag(argv.flags.around, "--around", 1);
  const maxChars = parseOptionalNumberFlag(
    argv.flags["max-chars"],
    "--max-chars",
    6000,
  );
  const includeChildren = argv.flags["include-children"] === true;

  let result;
  try {
    result = readMemContext({
      sessionId: id,
      filter: f,
      grep,
      turns: nTurns,
      around,
      maxChars,
      includeChildren,
    });
  } catch (error) {
    if (error instanceof MemSessionNotFoundError) {
      printWarnings(error.warnings);
      die(error.message);
    }
    throw error;
  }
  printWarnings(result.warnings);
  const s = result.session;

  if (argv.flags.json) {
    console.log(
      JSON.stringify(
        {
          session: s,
          query: result.query,
          total_turns: result.totalTurns,
          total_hit_turns: result.totalHitTurns,
          merged_children: result.mergedChildren,
          anchor: result.anchor,
          turns: result.turns.map((t) => ({
            idx: t.idx,
            role: t.role,
            text: t.text,
            is_hit: t.isHit,
          })),
        },
        null,
        2,
      ),
    );
    return;
  }

  // `hitIndices.length` from the legacy implementation — recomputed here for
  // the human-readable header only.
  const shown = grep
    ? Math.min(result.totalHitTurns, nTurns)
    : Math.min(nTurns, result.totalTurns);

  console.log(`# context: [${s.platform}] ${s.id}`);
  if (s.title) console.log(`# title: ${s.title}`);
  if (s.cwd) console.log(`# cwd:   ${shortPath(s.cwd)}`);
  if (grep)
    console.log(
      `# query: "${grep}"  hit_turns=${result.totalHitTurns}  showing top ${shown}`,
    );
  else if (result.anchor === "before-compaction")
    console.log(
      `# no grep — showing turns before the latest compaction boundary (${result.turns.length} of ${result.totalTurns})`,
    );
  else
    console.log(
      `# no grep — showing first ${shown} turns of ${result.totalTurns}`,
    );
  if (result.mergedChildren > 0)
    console.log(`# merged_children: ${result.mergedChildren}`);
  console.log(
    `# turns shown: ${result.turns.length}  budget_used: ${result.budgetUsed}/${result.maxChars} chars`,
  );
  console.log("");

  for (const t of result.turns) {
    const marker = t.isHit ? "  ← hit" : "";
    console.log(`## turn ${t.idx} (${t.role})${marker}\n`);
    console.log(t.text);
    console.log("\n---\n");
  }
}

function parsePhaseFlag(raw: unknown): MemPhase {
  if (raw === undefined || raw === false) return "all";
  if (raw === "brainstorm" || raw === "implement" || raw === "all") return raw;
  die(`unknown --phase: ${String(raw)} (expected brainstorm|implement|all)`);
}

function cmdExtract(argv: Argv): void {
  const id = argv.positional[0];
  if (!id) die("usage: extract <session-id>");
  const f = buildFilter(argv.flags);

  const phase = parsePhaseFlag(argv.flags.phase);
  const grepRaw = argv.flags.grep;
  const grep = typeof grepRaw === "string" ? grepRaw.toLowerCase() : undefined;

  let result;
  try {
    result = extractMemDialogue({ sessionId: id, filter: f, phase, grep });
  } catch (error) {
    if (error instanceof MemSessionNotFoundError) {
      printWarnings(error.warnings);
      die(error.message);
    }
    throw error;
  }

  printWarnings(result.warnings);

  const s = result.session;
  if (argv.flags.json) {
    console.log(
      JSON.stringify(
        {
          session: s,
          phase: result.phase,
          windows: result.windows,
          total_turns: result.totalTurns,
          groups: result.groups,
          turns: result.turns,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`# session: [${s.platform}] ${s.id}`);
  if (s.title) console.log(`# title: ${s.title}`);
  if (s.cwd) console.log(`# cwd:   ${shortPath(s.cwd)}`);
  if (s.created) console.log(`# date:  ${shortDate(s.created)}`);
  console.log(
    `# phase: ${result.phase}  turns: ${result.turns.length}/${result.totalTurns}` +
      (grep ? ` (filtered by /${grep}/)` : "") +
      (result.windows.length > 0 ? `  windows: ${result.windows.length}` : ""),
  );
  console.log("");
  for (const g of result.groups) {
    if (g.label !== null) console.log(`--- task: ${g.label} ---\n`);
    for (const t of g.turns) {
      console.log(`## ${t.role === "user" ? "Human" : "Assistant"}\n`);
      console.log(t.text);
      console.log("\n---\n");
    }
  }
}

function cmdHelp(): void {
  console.log(`mini-trellis mem — list/search Claude/Codex/OpenCode/Pi/OMP/Antigravity sessions

commands:
  check [--path PATH] [--hygiene] inspect local Markdown, links, duplicates and rule candidates (read-only)
  docs <query> [--path PATH]     find project documents only; excludes archive/legacy, journals and tasks
  recall <query>                find project documents and past dialogue (default 3 hits)
  read <ref...>                 expand refs copied from recall (one batch budget)
  list                          list sessions (default if no command)
  search <keyword>              find sessions whose contents match keyword
  context <session-id>          drill-down: top-N hit turns + surrounding context
                                (paired with search; use --grep KW to anchor)
  extract <session-id>          dump cleaned dialogue (use --grep KW to filter turns)
  projects                      list active projects (cwds) with session counts —
                                use this to discover which --cwd to pass to search

flags:
  --platform ${PLATFORM_HELP}   default all
  --since YYYY-MM-DD                     inclusive lower bound
  --until YYYY-MM-DD                     inclusive upper bound
  --global                               include all projects (default: cwd-scoped)
  --source docs|history|all             recall sources (default all). --path limits documents only
  --continue <next>                      recall: same query, next results / read: same doc ref, unread text
  --successor                            read: open the verified replacement of one document
  --cwd <path>                           override the project cwd
  --limit N                              cap output (default 50)
  --grep KW                              extract / context: filter turns by keyword (multi-token AND)
  --turns N                              context: number of hit turns to return (default 3)
  --around N                             context: turns of surrounding context per hit (default 1)
  --max-chars N                          context: text budget 6000; recall/read: stdout 3000/4000
                                         (includes refs, titles, status; diagnostics on stderr)
  --include-children                     search / context: merge OpenCode, OMP, or Antigravity sub-agent sessions into parent
  --hygiene                              check: enable T3 Discussion Room doc hygiene rules (auto in t3-discussion profile)
  --json                                 emit JSON
  --help, -h                             show this help

examples:
  mini-trellis mem list
  mini-trellis mem list --global --platform claude --since 2026-04-01
  mini-trellis mem search "session insight" --global
  mini-trellis mem extract 5842592d --grep memory
  mini-trellis mem recall "release cadence"
  mini-trellis mem read "<ref copied from recall>"

organize selected history:
  Ask the mini-trellis-session-insight skill to organize selected sessions or
  supplied Markdown/text exports into existing project documents.
  context is an excerpt; extract is unbounded (redirect large sessions to a
  temporary file and read bounded pages). No automatic history scan or commit.
  Native history: Claude, Codex, OpenCode V1, Pi, OMP, Antigravity. OpenCode V2, CodeBuddy,
  Cursor and DeepSeek Harness raw history are not parsed.
`);
}

// ---------- entry ----------

export function runMem(args: readonly string[]): void {
  const argv = parseArgv(args);
  if (
    argv.flags.help ||
    argv.flags.h ||
    argv.cmd === "help" ||
    argv.cmd === "--help"
  ) {
    return cmdHelp();
  }
  switch (argv.cmd) {
    case "check":
      return cmdCheck(argv);
    case "list":
      return cmdList(argv);
    case "search":
      return cmdSearch(argv);
    case "extract":
      return cmdExtract(argv);
    case "context":
      return cmdContext(argv);
    case "projects":
      return cmdProjects(argv);
    case "docs":
    case "recall":
      return cmdRecall(argv);
    case "read":
      return cmdRead(argv);
    default:
      die(`unknown command: ${argv.cmd} (try 'help')`);
  }
}
