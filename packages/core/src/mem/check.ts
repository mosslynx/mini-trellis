import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { discoverDocs, linkedPaths, readDocText } from "./docs.js";
import { parseDocLineage, parseLineageMarks } from "./lineage.js";
import type { MemWarning } from "./types.js";

export interface KnowledgeIssue {
  kind:
    | "broken-link"
    | "lineage"
    | "duplicate"
    | "conflict-candidate"
    | "unconfirmed"
    | "pending-implementation"
    | "review-due"
    | "invalid-date";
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
function missing(root: string, relative: string): boolean {
  const parts = relative.split("/");
  let current = root;
  for (const [index, part] of parts.entries()) {
    if (part.startsWith(".") && !(index === 0 && part === ".trellis"))
      return false;
    current = path.join(current, part);
    try {
      const info = fs.lstatSync(current);
      if (info.isSymbolicLink()) return false;
      if (index === parts.length - 1) return !info.isFile();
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

/** Read the bounded document corpus only. No history, writes, or external links. */
export function checkKnowledge(cwd: string, scope?: string): KnowledgeReport {
  const scan = discoverDocs(cwd, { path: scope });
  const counts = { spec: 0, research: 0, journals: 0, documents: 0 };
  const issues: KnowledgeIssue[] = [];
  const hashes = new Map<string, string>();
  const rules = new Map<
    string,
    { file: string; value: string; line: number }
  >();
  const successors = new Map<string, string>();
  const today = new Date().toISOString().slice(0, 10);
  const warnings = scan.warnings.slice();
  let links = 0;
  let truncated = false;
  function report(issue: KnowledgeIssue): void {
    if (issues.length < 500) issues.push(issue);
    else truncated = true;
  }
  for (const doc of scan.docs) {
    const file = doc.relPath;
    if (file.startsWith(".trellis/workspace/")) {
      if (/\/journal(?:-\d+)?\.md$/i.test(file)) counts.journals++;
      continue;
    }
    if (doc.archived || /(^|\/)(?:legacy|archive)\//i.test(file)) continue;
    const text = readDocText(scan.root, doc.filePath, warnings);
    if (text === undefined) continue;
    counts.documents++;
    if (file.startsWith(".trellis/spec/") && !/\/index\.md$/i.test(file))
      counts.spec++;
    if (
      file.startsWith(".trellis/research/") &&
      !/\/(?:README|index)\.md$/i.test(file)
    )
      counts.research++;
    const meta = parseLineageMarks(text);
    const lineage = parseDocLineage(text, scan.root, file);
    if (lineage.fault)
      report({ kind: "lineage", path: file, detail: lineage.fault });
    if (lineage.supersededBy) successors.set(file, lineage.supersededBy);
    const lines = prose(text);
    for (const target of linkedPaths(
      scan.root,
      doc.filePath,
      lines.join("\n"),
    )) {
      if (++links > 10000) {
        truncated = true;
        break;
      }
      const relative = path
        .relative(scan.root, target)
        .split(path.sep)
        .join("/");
      if (missing(scan.root, relative))
        report({ kind: "broken-link", path: file, detail: relative });
    }
    if (lineage.superseded || meta.status === "deprecated") continue;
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
          meta.status === "planned" ? "pending-implementation" : "unconfirmed",
        path: file,
        detail: meta.status,
      });
      continue;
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
  }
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
