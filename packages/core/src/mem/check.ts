import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  allowedDocPath,
  checkableLinks,
  scanDocuments,
  type DiscoveredDoc,
  type ScanVisitContext,
} from "./docs.js";
import {
  hasExplicitDeprecationMark,
  parseDocLineage,
  parseLineageMarks,
} from "./lineage.js";
import type { MemWarning } from "./types.js";

export interface CheckKnowledgeOptions {
  /**
   * Enable opt-in document hygiene checks (oversized active docs and
   * deprecated/superseded specs under `docs/specs/` or `doc/specs/`).
   * Defaults to `false`.
   */
  hygiene?: boolean;
  /** Optional sink invoked once per discovered document (active and archived),
   * letting callers like `status` collect doc counts in the same single pass. */
  onDoc?: (doc: DiscoveredDoc) => void;
}

export interface KnowledgeIssue {
  kind:
    | "broken-link"
    | "lineage"
    | "duplicate"
    | "conflict-candidate"
    | "unconfirmed"
    | "pending-implementation"
    | "review-due"
    | "invalid-date"
    | "oversized-doc"
    | "deprecated-spec";
  path: string;
  detail: string;
  related?: string;
  line?: number;
}
export interface KnowledgeReport {
  counts: {
    spec: number;
    research: number;
    journals: number;
    documents: number;
  };
  issues: KnowledgeIssue[];
  incomplete: boolean;
  warnings: MemWarning[];
}

// Do not treat examples in code fences or Markdown comments as policy.
function prose(text: string): string[] {
  let fence = "";
  let front = false;
  return text
    .replace(/^\uFEFF/, "")
    .replace(/<!--[\s\S]*?-->/g, (s) => s.replace(/[^\n]/g, ""))
    .split(/\r?\n/)
    .map((line, index) => {
      if (index === 0 && line.trim() === "---") {
        front = true;
        return "";
      }
      if (front) {
        if (line.trim() === "---") front = false;
        return "";
      }
      if (fence) {
        const close = line.trim();
        if (
          close.length >= fence.length &&
          [...close].every((char) => char === fence[0])
        )
          fence = "";
        return "";
      }
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (open) {
        fence = open[1];
        return "";
      }
      return line.replace(/`[^`]*`/g, "");
    });
}

// Inspect path components only within this checkout, never follow a symlink.
function missing(root: string, relative: string, expectDir = false): boolean {
  const parts = relative.split("/").filter(Boolean);
  let current = root;
  for (const [index, part] of parts.entries()) {
    if (part.startsWith(".") && !(index === 0 && part === ".trellis"))
      return false;
    current = path.join(current, part);
    try {
      const info = fs.lstatSync(current);
      if (info.isSymbolicLink()) return false;
      if (index === parts.length - 1)
        return expectDir ? !info.isDirectory() : !info.isFile();
      if (!info.isDirectory()) return true;
      if (
        fs.existsSync(path.join(current, ".git")) ||
        fs.existsSync(path.join(current, ".trellis"))
      )
        return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
  }
  return false;
}

const HYGIENE_SIZE_PATH = /^(?:docs|doc|\.trellis\/research)\//;
const ACTIVE_SPEC_PATH = /^docs?\/specs\//;
const VERSIONED_SPEC = /^(.+)-v(\d+)\.mdx?$/i;
const MAX_HYGIENE_BYTES = 20 * 1024;
const MAX_HYGIENE_LINES = 400;

function countLines(text: string): number {
  if (!text) return 0;
  return text.replace(/\r?\n$/, "").split(/\r?\n/).length;
}

type SpecVersionMap = Map<string, { version: number; path: string }>;

/** Non-recursive same-directory scan for versioned spec siblings (`<stem>-v<N>.md`). */
function scanSpecDirVersions(
  dirAbs: string,
  dirRel: string,
  ctx: ScanVisitContext,
): SpecVersionMap {
  const latest: SpecVersionMap = new Map();
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    return latest;
  }
  const candidates: { rel: string; stem: string; version: number }[] = [];
  for (const entry of entries) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    const match = VERSIONED_SPEC.exec(entry.name);
    if (!match) continue;
    const abs = path.join(dirAbs, entry.name);
    const real = allowedDocPath(ctx.root, abs);
    if (!real) continue;
    const rel = path.relative(ctx.root, real).split(path.sep).join("/");
    if (!ACTIVE_SPEC_PATH.test(rel) || path.posix.dirname(rel) !== dirRel)
      continue;
    candidates.push({
      rel,
      stem: match[1].toLowerCase(),
      version: Number(match[2]),
    });
  }
  if (candidates.length > 0) ctx.ignored.prime(candidates.map((c) => c.rel));
  for (const item of candidates) {
    if (ctx.ignored(item.rel)) continue;
    const current = latest.get(item.stem);
    if (!current || item.version > current.version)
      latest.set(item.stem, { version: item.version, path: item.rel });
  }
  return latest;
}

/** Read the bounded document corpus only. No history, writes, or external links. */
export function checkKnowledge(
  cwd: string,
  scope?: string,
  options?: CheckKnowledgeOptions,
): KnowledgeReport {
  const hygiene = options?.hygiene === true;
  const counts = { spec: 0, research: 0, journals: 0, documents: 0 };
  const issues: KnowledgeIssue[] = [];
  const hashes = new Map<string, string>();
  const rules = new Map<
    string,
    { file: string; value: string; line: number }
  >();
  const successors = new Map<string, string>();
  const specDirs = new Map<string, SpecVersionMap>();
  const today = new Date().toISOString().slice(0, 10);
  let links = 0;
  let truncated = false;
  function report(issue: KnowledgeIssue): void {
    if (issues.length < 500) issues.push(issue);
    else truncated = true;
  }
  const scan = scanDocuments(
    cwd,
    {
      path: scope,
      onDoc(doc) {
        options?.onDoc?.(doc);
        if (
          doc.relPath.startsWith(".trellis/workspace/") &&
          /\/journal(?:-\d+)?\.md$/i.test(doc.relPath)
        )
          counts.journals++;
      },
      skipRead: (doc) =>
        doc.archived || doc.relPath.startsWith(".trellis/workspace/"),
    },
    (doc, text, _docLinks, ctx) => {
      const file = doc.relPath;
      counts.documents++;
      if (file.startsWith(".trellis/spec/") && !/\/index\.md$/i.test(file))
        counts.spec++;
      if (
        file.startsWith(".trellis/research/") &&
        !/\/(?:README|index)\.md$/i.test(file)
      )
        counts.research++;
      const meta = parseLineageMarks(text);
      const lineage = parseDocLineage(text, ctx.root, file);
      if (lineage.fault)
        report({ kind: "lineage", path: file, detail: lineage.fault });
      if (lineage.supersededBy) successors.set(file, lineage.supersededBy);
      const lines = prose(text);
      for (const target of checkableLinks(
        ctx.root,
        doc.filePath,
        lines.join("\n"),
        hygiene,
      )) {
        if (++links > 10000) {
          truncated = true;
          break;
        }
        const relative =
          path.relative(ctx.root, target.file).split(path.sep).join("/") +
          (target.isDir ? "/" : "");
        if (missing(ctx.root, relative, target.isDir))
          report({ kind: "broken-link", path: file, detail: relative });
      }
      if (hygiene) {
        if (ACTIVE_SPEC_PATH.test(file)) {
          let newerSibling: string | undefined;
          const versionMatch = VERSIONED_SPEC.exec(path.posix.basename(file));
          if (versionMatch) {
            const dirRel = path.posix.dirname(file);
            let dirMap = specDirs.get(dirRel);
            if (!dirMap) {
              dirMap = scanSpecDirVersions(
                path.dirname(doc.filePath),
                dirRel,
                ctx,
              );
              specDirs.set(dirRel, dirMap);
            }
            const best = dirMap.get(versionMatch[1].toLowerCase());
            if (best && Number(versionMatch[2]) < best.version)
              newerSibling = best.path;
          }
          if (newerSibling) {
            report({
              kind: "deprecated-spec",
              path: file,
              related: newerSibling,
              detail: "Superseded by newer version; move to docs/archive/",
            });
          } else if (
            lineage.superseded ||
            meta.status === "deprecated" ||
            hasExplicitDeprecationMark(text)
          ) {
            report({
              kind: "deprecated-spec",
              path: file,
              ...(lineage.supersededBy
                ? { related: lineage.supersededBy }
                : {}),
              detail:
                "Deprecated or superseded spec in active specs; move to docs/archive/",
            });
          }
        }
        if (HYGIENE_SIZE_PATH.test(file)) {
          const lineCount = countLines(text);
          if (doc.bytes > MAX_HYGIENE_BYTES || lineCount > MAX_HYGIENE_LINES) {
            const kb = (doc.bytes / 1024).toFixed(1);
            report({
              kind: "oversized-doc",
              path: file,
              detail: `${kb} KB, ${lineCount} lines (limit: 20 KB / 400 lines); split or move finished reports to docs/archive/`,
            });
          }
        }
      }
      if (lineage.superseded || meta.status === "deprecated") return;
      if (meta.reviewBy) {
        const date = meta.reviewBy;
        if (
          !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          !Number.isFinite(Date.parse(date)) ||
          new Date(date).toISOString().slice(0, 10) !== date
        )
          report({
            kind: "invalid-date",
            path: file,
            detail: "Expected review_by YYYY-MM-DD",
          });
        else if (date <= today)
          report({ kind: "review-due", path: file, detail: date });
      }
      const normalized = text.replace(/\r\n/g, "\n").trim();
      if (normalized) {
        const hash = createHash("sha256").update(normalized).digest("hex");
        const previous = hashes.get(hash);
        if (previous)
          report({
            kind: "duplicate",
            path: file,
            related: previous,
            detail: "Same document text",
          });
        else hashes.set(hash, file);
      }
      if (meta.status === "proposed" || meta.status === "planned") {
        report({
          kind:
            meta.status === "planned"
              ? "pending-implementation"
              : "unconfirmed",
          path: file,
          detail: meta.status,
        });
        return;
      }
      // Same named setting with different values is a lead for human review.
      // Do not print the values or infer that either side is necessarily wrong.
      for (const [index, line] of lines.entries()) {
        const match =
          /^(?:[-*] )?([\p{L}][\p{L}\d_.-]{1,63})\s*[:：=]\s*(.{1,240})$/u.exec(
            line,
          );
        if (
          !match ||
          /^(status|superseded_by|review_by|note|https?|example|备注|示例)$/i.test(
            match[1],
          )
        )
          continue;
        const key = match[1].toLowerCase();
        const value = match[2].trim();
        if (!value) continue;
        const previous = rules.get(key);
        if (!previous) {
          if (rules.size >= 10000) {
            truncated = true;
            break;
          }
          rules.set(key, { file, value, line: index + 1 });
        } else if (previous.file !== file && previous.value !== value)
          report({
            kind: "conflict-candidate",
            path: file,
            line: index + 1,
            related: previous.file,
            detail: `${key} differs from line ${previous.line}. Verify scope.`,
          });
      }
    },
  );
  const warnings = scan.warnings.slice();
  const visited = new Set<string>();
  for (const first of successors.keys()) {
    let file: string | undefined = first;
    const chain = new Set<string>();
    while (file && !visited.has(file)) {
      if (chain.has(file)) {
        report({ kind: "lineage", path: file, detail: "cycle" });
        break;
      }
      chain.add(file);
      file = successors.get(file);
    }
    for (const item of chain) visited.add(item);
  }
  if (truncated)
    warnings.push({
      code: "check-limit",
      message: "Knowledge check reached its reporting or scan limit.",
    });
  return { counts, issues, incomplete: warnings.length > 0, warnings };
}
