/**
 * Local knowledge-lineage marks for Markdown notes.
 *
 * Strict, bounded parsing only — no YAML library and no network. Recognizes
 * `status`, `review_by`, and `superseded_by` in YAML front matter or as
 * ATX-heading / bare lines in a short preamble.
 *
 * An invalid, missing, escaping, or self `superseded_by` target is not
 * followed. `status: superseded` alone still marks the note. One file parse
 * does not walk a successor chain.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { allowedDocPath } from "./docs.js";
import type { LineageFault, NoteStatus } from "./types.js";

export interface DocLineage {
  /** True when the note is marked superseded by a recognized convention. */
  superseded: boolean;
  /**
   * Repo-relative posix path of the successor when `superseded_by` resolves
   * to a different allowed in-project Markdown file. Omitted otherwise.
   */
  supersededBy?: string;
  /** Why a declared target was not followed. Omitted when the mark is usable. */
  fault?: LineageFault;
}

export interface RawLineageMark {
  status?: NoteStatus;
  reviewBy?: string;
  statusSuperseded: boolean;
  supersededByRaw?: string;
}

function relPosix(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join("/");
}

function sourcePosix(sourceRel: string | undefined): string | undefined {
  if (!sourceRel) return undefined;
  const normalized = sourceRel.split(/[/\\]/).join("/");
  return normalized || undefined;
}

/** Unquoted or simply-quoted scalar; reject anything nested or multi-line. */
function scalar(raw: string): string | undefined {
  const t = raw.trim();
  if (!t) return undefined;
  if (
    (t.startsWith('"') && t.endsWith('"')) ||
    (t.startsWith("'") && t.endsWith("'"))
  ) {
    const inner = t.slice(1, -1);
    if (!inner || /[\r\n]/.test(inner)) return undefined;
    return inner;
  }
  if (/[#:{}[\],]|^\s|\s$/.test(t) || /\s{2,}/.test(t)) return undefined;
  return t;
}

const STATUS_RE = /^(#{1,6}\s+)?status:\s*(.+)$/i;
const SUPERSEDED_BY_RE = /^(#{1,6}\s+)?superseded_by:\s*(.+)$/i;
const REVIEW_BY_RE = /^review_by:\s*(.+)$/i;
const DEPRECATED_FLAG_RE = /^deprecated:\s*(.+)$/i;

function applyLine(
  mark: RawLineageMark,
  line: string,
  state: { deprecatedFlag: boolean },
): void {
  // Nested keys stay inside their parent. They do not retarget the whole note.
  if (/^\s/.test(line)) return;
  const trimmed = line.trim();
  if (!trimmed) return;
  const status = STATUS_RE.exec(trimmed);
  if (status) {
    const value = scalar(status[2] ?? "")?.toLowerCase();
    if (value === "superseded") mark.statusSuperseded = true;
    else if (value === "已废止" || value === "已废弃")
      mark.status = "deprecated";
    else if (
      value &&
      /^(active|proposed|planned|implemented|deprecated)$/.test(value)
    )
      mark.status = value as NoteStatus;
    return;
  }
  const deprecatedFlag = DEPRECATED_FLAG_RE.exec(trimmed);
  if (deprecatedFlag) {
    if (scalar(deprecatedFlag[1] ?? "")?.toLowerCase() === "true")
      state.deprecatedFlag = true;
    return;
  }
  const review = REVIEW_BY_RE.exec(trimmed);
  if (review) {
    mark.reviewBy = scalar(review[1] ?? "");
    return;
  }
  const by = SUPERSEDED_BY_RE.exec(trimmed);
  if (by) {
    const value = scalar(by[2] ?? "");
    if (value) mark.supersededByRaw = value;
  }
}

/** Only a delimited header is metadata. A horizontal rule alone must not
 * turn later body examples into lineage declarations. */
export function frontMatterEnd(text: string): number {
  const start = /^\uFEFF?---[ \t]*\r?\n/.exec(text);
  if (!start) return 0;
  const close = /^---[ \t]*\r?$/gm;
  close.lastIndex = start[0].length;
  return close.test(text) ? close.lastIndex : 0;
}

/** Scan complete lines in the preamble. Stop at the
 * first ordinary body line, including after a front-matter block. */
export function parseLineageMarks(text: string): RawLineageMark {
  const mark: RawLineageMark = { statusSuperseded: false };
  const state = { deprecatedFlag: false };
  const source = text.replace(/^\uFEFF/, "");
  const end = frontMatterEnd(source);
  for (const match of source.matchAll(/[^\n]*\n|[^\n]+$/g)) {
    const line = match[0].trimEnd();
    if (match.index < end) {
      applyLine(mark, line, state);
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (
      STATUS_RE.test(trimmed) ||
      SUPERSEDED_BY_RE.test(trimmed) ||
      REVIEW_BY_RE.test(trimmed) ||
      DEPRECATED_FLAG_RE.test(trimmed)
    ) {
      applyLine(mark, line, state);
      continue;
    }
    if (/^#{1,6}\s+superseded\s*$/i.test(trimmed)) continue;
    break;
  }
  if (state.deprecatedFlag) mark.status = "deprecated";
  return mark;
}

const DEPRECATED_WORD_G = /\b(?:deprecated|superseded)\b|已废止|已废弃/gi;
const NEGATION_BEFORE =
  /(?:\b(?:not|never|non|un|no\s+longer)[-\s]+|(?:未|非|不|并非|尚未)(?:被)?)$/i;
const HEADING_TAG_PREFIX =
  /(?:^|(?:[([（【—–:|/]|\s-)\s*)(?:(?:deprecated|superseded)\b|已废止|已废弃)/i;
const OPENING_BANNER = /^(?:(?:deprecated|superseded)\b|已废止|已废弃)/i;
const NEGATIVE_FLAG =
  /^(?:(?:deprecated|superseded)\b|已废止|已废弃)\s*[:：=]\s*["']?(?:false|no|0|none|off|n\/a|not\s+applicable|否|无|未(?:废止|废弃|被取代)|现行)["']?(?:\s*(?:[#([（].*|[.;。；])?\s*$)/i;
const OPENING_STATUS =
  /^(?:(?:[\w-]+\s+)?status|[\p{sc=Han}]{0,4}状态)\s*[:：]\s*(.+)$/iu;
const SELF_DEPRECATED =
  /(?:本(?:文档|文件|规格|规范)\s*已(?:废止|废弃)|this\s+(?:doc|document|spec|specification|file)\s+is\s+(?:deprecated|superseded)\b)/i;

function hasAffirmativeDeprecation(s: string): boolean {
  for (const m of s.matchAll(DEPRECATED_WORD_G)) {
    if (!NEGATION_BEFORE.test(s.slice(0, m.index))) return true;
  }
  return false;
}

/** Detect explicit self-deprecation or supersession banners in H1 headings or
 * opening lines (excluding negated/non-tag phrases like `# Not deprecated`). */
export function hasExplicitDeprecationMark(text: string): boolean {
  const source = text.slice(0, 8192).replace(/^\uFEFF/, "");
  const fmEnd = frontMatterEnd(source);
  const raw = source
    .slice(fmEnd)
    .replace(/<!--[\s\S]*?-->/g, "")
    .split(/\r?\n/, 41);
  let seen = 0;
  let fence = "";
  for (const rawLine of raw) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (fence) {
      if (
        trimmed.length >= fence.length &&
        [...trimmed].every((c) => c === fence[0])
      )
        fence = "";
      continue;
    }
    const open = /^(`{3,}|~{3,})/.exec(trimmed);
    if (open) {
      fence = open[1];
      continue;
    }
    if (/^#{2,6}\s/.test(trimmed)) break;
    if (++seen > 15) break;
    if (/^#\s/.test(trimmed)) {
      const title = trimmed.replace(/^#\s+/, "").trim();
      if (HEADING_TAG_PREFIX.test(title) && hasAffirmativeDeprecation(title))
        return true;
      continue;
    }
    const clean = trimmed
      .replace(/^(?:>\s*)+/, "")
      .replace(/[*_`]/g, "")
      .trim();
    const banner = clean.replace(/^(?:\[![A-Z]+\]\s*)*[^\p{L}\p{N}]+/u, "");
    if (
      !NEGATIVE_FLAG.test(banner) &&
      (OPENING_BANNER.test(banner) || SELF_DEPRECATED.test(clean))
    )
      return true;
    const status = OPENING_STATUS.exec(clean);
    if (
      status &&
      !/^(?:active|现行)/i.test(status[1].trim()) &&
      hasAffirmativeDeprecation(status[1])
    )
      return true;
  }
  return false;
}

function escapesProject(raw: string): boolean {
  return (
    /:\/\//.test(raw) ||
    raw.startsWith("/") ||
    raw.startsWith("~") ||
    path.isAbsolute(raw) ||
    raw.split(/[/\\]/).includes("..")
  );
}

/**
 * Resolve `superseded_by` to an allowed in-project Markdown path, or ignore it.
 * Does not check self-reference; callers compare the result with the source.
 */
export function resolveSupersededBy(
  root: string,
  raw: string,
): string | undefined {
  if (!raw || escapesProject(raw)) return undefined;
  const normalized = raw.split(/[/\\]/).join("/");
  if (!normalized || normalized === ".") return undefined;
  const abs = path.resolve(root, normalized);
  const real = allowedDocPath(root, abs);
  if (!real) return undefined;
  try {
    if (!fs.statSync(real).isFile()) return undefined;
  } catch {
    return undefined;
  }
  return relPosix(root, real);
}

/** Parse lineage for one document. Does not read the successor. */
export function parseDocLineage(
  text: string,
  root: string,
  sourceRel?: string,
): DocLineage {
  const mark = parseLineageMarks(text);
  if (!mark.supersededByRaw) {
    return mark.statusSuperseded ? { superseded: true } : { superseded: false };
  }
  if (escapesProject(mark.supersededByRaw)) {
    return {
      superseded: mark.statusSuperseded,
      fault: "escapes-project",
    };
  }
  const successor = resolveSupersededBy(root, mark.supersededByRaw);
  if (!successor) {
    return {
      superseded: mark.statusSuperseded,
      fault: "missing-target",
    };
  }
  if (successor === sourcePosix(sourceRel)) {
    return {
      superseded: mark.statusSuperseded,
      fault: "self",
    };
  }
  return { superseded: true, supersededBy: successor };
}
