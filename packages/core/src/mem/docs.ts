/**
 * Project document discovery for unified recall.
 *
 * Scope (plan §4B), applied without any user configuration:
 *   - `.trellis/spec|research|workspace` Markdown, read even when gitignored
 *   - root `README*.md`, `AGENTS.md`, `CLAUDE.md`
 *   - `docs/` and `doc/` Markdown and MDX, read as text
 *   - one bounded level of in-repo relative Markdown links
 *
 * Ordinary documents honor `.gitignore`; `.trellis` is always read but its
 * `.runtime` directory, scripts, and secret-looking files are not. A non-git
 * project uses the working directory plus a fixed set of excluded directories.
 * Running from a repository subdirectory resolves the same root.
 *
 * Batch sizes control work per operation. A cancelled scan identifies where
 * it stopped and never claims complete coverage.
 */

import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { StringDecoder } from "node:string_decoder";

import type { DocumentScanOptions, MemWarning } from "./types.js";

const ROOT_README = /^README.*\.md$/i;
const KNOWLEDGE_PATH = /^\.trellis\/(spec|research|workspace)\//;
const ARCHIVED_PATH = /(^|\/)(archive|legacy)(\/|$)/i;

const MARKDOWN_EXT = new Set([".md", ".mdx"]);

/** Directories never descended into, git or not. */
const EXCLUDED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "out",
  ".git",
  ".runtime",
  "__pycache__",
  ".venv",
  "venv",
]);

/** File names that look like secrets. Never read, even inside `.trellis`. */
const SECRET_NAMES = /(?:^|.*\.)(?:env|pem|key|crt|p12|pfx|keystore)$/i;

/** Optional routes for documents reached through a symlink or a Markdown link. */
export interface DocRoute {
  alias?: string;
  linkedFrom?: string;
}

export interface DiscoveredDoc extends DocRoute {
  /** Absolute path. */
  filePath: string;
  /** Path relative to the project root, posix separators. */
  relPath: string;
  /** Where the discovery came from. */
  origin: "trellis" | "root" | "docs" | "link";
  /** True when the file lives under an `archive` or `legacy` directory (such as `docs/archive/`, `doc/archive/`, or `.trellis/research/archive/`). */
  archived: boolean;
  /** Byte size at discovery. */
  bytes: number;
}

export interface DocSources {
  root: string;
  find(rel: string, route?: DocRoute): DiscoveredDoc | undefined;
  /** Existing paths whose partial discovery prevented verification. */
  unverified?: ReadonlySet<string>;
}

export interface DocDiscovery {
  root: string;
  /** True when `root` is inside a git work tree. */
  git: boolean;
  docs: DiscoveredDoc[];
  warnings: MemWarning[];
}

export interface DiscoverDocsOptions extends DocumentScanOptions {
  currentOnly?: boolean;
  path?: string;
}

export interface ScanDocumentsOptions extends DiscoverDocsOptions {
  /** Called once per discovered document (including archived/skipped ones). */
  onDoc?: (doc: DiscoveredDoc) => void;
  /** Skip reading file text and link expansion for matching documents. */
  skipRead?: (doc: DiscoveredDoc) => boolean;
}

/**
 * Resolve the project root for `start`.
 *
 * Use the nearest initialized `.trellis` project, stopping at an independent
 * Git root. Uninitialized repositories use their Git root; non-Git directories
 * without an initialized ancestor stay at `start`. Neighboring worktrees and
 * nested independent repositories never inherit parent project memory.
 */
export function resolveProjectRoot(start: string): {
  root: string;
  git: boolean;
} {
  const abs = path.resolve(start);
  let realStart: string;
  try {
    realStart = fs.realpathSync(abs);
  } catch {
    return { root: abs, git: false };
  }
  let gitRoot: string | undefined;
  try {
    const out = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: realStart,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).trim();
    const real = fs.realpathSync(out);
    if (realStart === real || realStart.startsWith(real + path.sep))
      gitRoot = real;
  } catch {
    // Non-Git projects still share the nearest initialized memory directory.
  }
  let current = realStart;
  for (;;) {
    try {
      if (fs.lstatSync(path.join(current, ".trellis")).isDirectory()) {
        return { root: current, git: gitRoot !== undefined };
      }
    } catch {
      // No initialized project at this level.
    }
    if (current === gitRoot) return { root: current, git: true };
    const marker = path.join(current, ".git");
    if (fs.existsSync(marker)) {
      // An empty .git mount is a boundary, but contains no repository.
      const repo = fs.statSync(marker, { throwIfNoEntry: false });
      const root =
        repo?.isFile() || fs.existsSync(path.join(marker, "HEAD"))
          ? current
          : realStart;
      return { root, git: gitRoot !== undefined };
    }
    const parent = path.dirname(current);
    if (parent === current) return { root: realStart, git: false };
    current = parent;
  }
}

interface IgnoreChecker {
  (rel: string): boolean;
  prime(rels: string[]): void;
}

/** Batch directory entries through Git; failures skip ordinary sources. */
function gitIgnoreChecker(
  root: string,
  git: boolean,
  warnings: MemWarning[],
): IgnoreChecker {
  const cache = new Map<string, boolean>();
  const prime = (rels: string[]): void => {
    if (!git) return;
    const pending = [...new Set(rels)].filter((rel) => !cache.has(rel));
    // Bound each subprocess input, including the possible echoed path list.
    let start = 0;
    let bytes = 0;
    for (let i = 0; i < pending.length; i++) {
      bytes += Buffer.byteLength(pending[i]) + 1;
      if (bytes >= 256 * 1024) {
        check(pending.slice(start, i + 1));
        start = i + 1;
        bytes = 0;
      }
    }
    if (start < pending.length) check(pending.slice(start));
  };
  function check(pending: string[]): void {
    try {
      const res = spawnSync("git", ["check-ignore", "--stdin", "-z"], {
        cwd: root,
        input:
          pending
            .map((rel) => (rel.startsWith(":") ? "./" + rel : rel))
            .join("\0") + "\0",
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        timeout: 2000,
      });
      // Git rejects paths inside a submodule. Isolate a failing directory
      // without discarding unrelated siblings or retrying a missing Git binary.
      if (!res.error && res.status === 128 && pending.length > 1) {
        const parent = path.posix.dirname(pending[0]);
        if (pending.some((rel) => path.posix.dirname(rel) !== parent)) {
          const mid = Math.floor(pending.length / 2);
          check(pending.slice(0, mid));
          check(pending.slice(mid));
          return;
        }
      }
      if (res.error || (res.status !== 0 && res.status !== 1)) {
        throw new Error("Git ignore check failed");
      }
      const ignored = new Set(
        res.stdout.split("\0").map((rel) => rel.replace(/^\.\//, "")),
      );
      for (const rel of pending) cache.set(rel, ignored.has(rel));
    } catch {
      if (!warnings.some((w) => w.code === "doc-ignore-unavailable")) {
        warnings.push({
          code: "doc-ignore-unavailable",
          message: `Git ignore check failed at ${pending[0]}; check Git access and run mem recall again`,
        });
      }
      for (const rel of pending) cache.set(rel, true);
    }
  }
  return Object.assign(
    (rel: string): boolean => {
      prime([rel]);
      return cache.get(rel) ?? false;
    },
    { prime },
  );
}

function isSecret(name: string): boolean {
  return SECRET_NAMES.test(name) || name.endsWith(".secret");
}

function relPosix(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join("/");
}

function isHistoricalPath(relative: string): boolean {
  return (
    ARCHIVED_PATH.test(relative) ||
    /^\.trellis\/(workspace|tasks|work)(\/|$)/.test(relative)
  );
}

/** One policy for walking, linked documents and later ref expansion. */
export function allowedDocPath(root: string, abs: string): string | undefined {
  let real: string;
  try {
    real = fs.realpathSync(abs);
  } catch {
    return undefined;
  }
  const rel = relPosix(root, real);
  if (rel === ".." || rel.startsWith("../") || path.isAbsolute(rel))
    return undefined;
  const parts = rel.split("/");
  let parent = root;
  for (const segment of parts.slice(0, -1)) {
    parent = path.join(parent, segment);
    if (
      fs.existsSync(path.join(parent, ".git")) ||
      fs.existsSync(path.join(parent, ".trellis"))
    )
      return undefined;
  }
  const knowledge =
    parts[0] === ".trellis" &&
    ["spec", "research", "workspace"].includes(parts[1] ?? "");
  if (
    parts.some(
      (part, i) =>
        EXCLUDED_DIRS.has(part) ||
        (part.startsWith(".") && !(knowledge && i === 0)),
    )
  )
    return undefined;
  if (
    !MARKDOWN_EXT.has(path.extname(real).toLowerCase()) ||
    isSecret(path.basename(real))
  )
    return undefined;
  return real;
}

/** Read one regular file from the verified location. File size determines I/O
 * batching, never whether an otherwise eligible source can be searched. */
export function readDocText(
  root: string,
  file: string,
  warnings: MemWarning[],
): string | undefined {
  const real = allowedDocPath(root, file);
  const rel = relPosix(root, file);
  if (!real || real !== file) {
    warnings.push({
      code: "doc-unreadable",
      message: `${rel} moved outside its allowed source; check the path and recall again`,
    });
    return undefined;
  }
  let fd: number | undefined;
  try {
    fd = fs.openSync(
      real,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error("not a regular file");
    const buffer = Buffer.allocUnsafe(Math.min(stat.size + 1, 64 * 1024));
    const decoder = new StringDecoder("utf8");
    let text = "";
    let used = 0;
    while (used <= stat.size) {
      const n = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      used += n;
      text += decoder.write(buffer.subarray(0, n));
    }
    if (used !== stat.size || fs.fstatSync(fd).ctimeMs !== stat.ctimeMs) {
      warnings.push({
        code: "doc-changed",
        message: `${rel} changed while reading; recall again`,
      });
      return undefined;
    }
    return text + decoder.end();
  } catch {
    warnings.push({
      code: "doc-unreadable",
      message: `${rel} could not be read; check access and recall again`,
    });
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function inspectDoc(
  root: string,
  abs: string,
  origin: DiscoveredDoc["origin"],
  ignored: IgnoreChecker,
  warnings: MemWarning[],
): DiscoveredDoc | undefined {
  const real = allowedDocPath(root, abs);
  if (!real) return;
  const rel = relPosix(root, real);
  if (!KNOWLEDGE_PATH.test(rel) && ignored(rel)) return;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(real);
  } catch {
    warnings.push({
      code: "doc-unreadable",
      message: `${rel} could not be inspected; recall again`,
    });
    return;
  }
  if (!stat.isFile()) return;
  return {
    ...(abs !== real ? { alias: relPosix(root, abs) } : {}),
    filePath: real,
    relPath: rel,
    origin,
    archived: ARCHIVED_PATH.test(rel),
    bytes: stat.size,
  };
}

function isScanEntry(entry: fs.Dirent): boolean {
  return (
    entry.isDirectory() ||
    entry.isSymbolicLink() ||
    (entry.isFile() && MARKDOWN_EXT.has(path.extname(entry.name).toLowerCase()))
  );
}

/** A wave batches Git checks across siblings, including sparse trees with
 * one document per directory. Real directories are visited only once. */
function* walk(
  root: string,
  dir: string,
  visited: Set<string>,
  ignored: IgnoreChecker,
  warnings: MemWarning[],
  stop: (abs: string) => boolean,
  knowledge: boolean,
  currentOnly: boolean,
): Generator<string> {
  let dirs = [dir];
  while (dirs.length) {
    const pending: { abs: string; gitPath: string; entry: fs.Dirent }[] = [];
    for (const parent of dirs) {
      if (stop(parent)) return;
      try {
        const real = fs.realpathSync(parent);
        const rel = relPosix(root, real);
        if (
          rel === ".." ||
          rel.startsWith("../") ||
          path.isAbsolute(rel) ||
          visited.has(real)
        )
          continue;
        if (currentOnly && isHistoricalPath(rel)) continue;
        visited.add(real);
        for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
          // Git rejects paths below a symlink and would discard the entire batch.
          // Check the link itself on entry and its children under the real parent.
          if (isScanEntry(entry))
            pending.push({
              abs: path.join(parent, entry.name),
              gitPath: path.posix.join(rel, entry.name),
              entry,
            });
        }
      } catch {
        warnings.push({
          code: "doc-unreadable",
          message: `${relPosix(root, parent)} could not be scanned; check access and recall again`,
        });
      }
    }
    if (!knowledge) ignored.prime(pending.map((item) => item.gitPath));
    dirs = [];
    for (const { abs, gitPath, entry } of pending) {
      if (stop(abs)) return;
      if (currentOnly && isHistoricalPath(gitPath)) continue;
      if (!knowledge && ignored(gitPath)) continue;
      let directory = entry.isDirectory();
      if (entry.isSymbolicLink()) {
        try {
          const rel = relPosix(root, fs.realpathSync(abs));
          if (rel === ".." || rel.startsWith("../") || path.isAbsolute(rel))
            continue;
          if (currentOnly && isHistoricalPath(rel)) continue;
          directory = fs.statSync(abs).isDirectory();
        } catch {
          continue;
        }
      }
      if (directory) {
        if (
          EXCLUDED_DIRS.has(entry.name) ||
          (entry.name.startsWith(".") && entry.name !== ".trellis")
        )
          continue;
        dirs.push(abs);
      } else if (MARKDOWN_EXT.has(path.extname(entry.name).toLowerCase())) {
        yield abs;
      }
    }
  }
}

interface RawLinkMatch {
  rawTarget: string;
  start: number;
  end: number;
}

interface LinkFrame {
  linkStart?: number;
  destStart?: number;
  dest?: string;
  sawSpace?: boolean;
  hasTitle?: boolean;
}

/** Strictly O(n) single-pass inline Markdown link scanner supporting nested
 * balanced parentheses (e.g. `docs/new(1(2)).md`), nested links, and
 * angle-bracket destinations without backtracking. */
function* scanMarkdownLinks(text: string): Generator<RawLinkMatch> {
  const len = text.length;
  let lastBracket = -1;
  let justClosedStart = -1;
  let stack: LinkFrame[] = [];

  for (let i = 0; i < len; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 0x0a || ch === 0x0d) {
      stack = [];
      lastBracket = -1;
      justClosedStart = -1;
      continue;
    }

    const prevClosed = justClosedStart;
    justClosedStart = -1;

    let top = stack.length > 0 ? stack[stack.length - 1] : undefined;
    if (top?.dest !== undefined) {
      if (ch === 0x20 || ch === 0x09) {
        top.sawSpace = true;
        continue;
      }
      if (ch === 0x29 /* ) */) {
        if (top.linkStart !== undefined && top.dest.length > 0) {
          yield { rawTarget: top.dest, start: top.linkStart, end: i + 1 };
        }
        stack = [];
        lastBracket = -1;
        continue;
      }
      if (
        !top.hasTitle &&
        top.sawSpace &&
        (ch === 0x22 /* " */ || ch === 0x27 /* ' */)
      ) {
        let k = i + 1;
        while (k < len) {
          const c = text.charCodeAt(k);
          if (c === ch || c === 0x0a || c === 0x0d) break;
          k++;
        }
        if (k < len && text.charCodeAt(k) === ch) {
          top.hasTitle = true;
          i = k;
          continue;
        }
      }
      // Unexpected character after destination invalidates this pending link;
      // fall through so a `[` here starts the next candidate without backtracking.
      stack = [];
      top = undefined;
    }

    if (ch === 0x5b /* [ */) {
      lastBracket = i;
      continue;
    }
    if (ch === 0x5d /* ] */) {
      if (lastBracket >= 0) {
        justClosedStart = lastBracket;
        lastBracket = -1;
      }
      continue;
    }
    if (ch === 0x28 /* ( */) {
      if (prevClosed >= 0) {
        stack.push({ linkStart: prevClosed, destStart: i + 1 });
      } else if (top) {
        stack.push({});
      }
      continue;
    }
    if (!top) continue;

    if (ch === 0x29 /* ) */) {
      stack.pop();
      if (top.linkStart !== undefined && top.destStart !== undefined) {
        if (i > top.destStart) {
          yield {
            rawTarget: text.slice(top.destStart, i),
            start: top.linkStart,
            end: i + 1,
          };
          stack = [];
          lastBracket = -1;
        }
      }
      continue;
    }
    if (ch === 0x20 || ch === 0x09) {
      if (top.linkStart === undefined || top.destStart === undefined) {
        stack = [];
      } else if (i === top.destStart) {
        stack = [top];
        top.destStart = i + 1;
      } else {
        stack = [top];
        top.dest = text.slice(top.destStart, i);
        top.sawSpace = true;
      }
      continue;
    }
    if (ch === 0x3c /* < */) {
      if (top.linkStart !== undefined && i === top.destStart) {
        let k = i + 1;
        while (k < len) {
          const c = text.charCodeAt(k);
          if (c === 0x3e /* > */ || c === 0x3c || c === 0x0a || c === 0x0d)
            break;
          k++;
        }
        if (k < len && text.charCodeAt(k) === 0x3e && k > i + 1) {
          stack = [top];
          top.dest = text.slice(i + 1, k);
          top.sawSpace = false;
          i = k;
          continue;
        }
      }
      stack = [];
      continue;
    }
    if (ch === 0x3e /* > */) {
      stack = [];
    }
  }
}

/** A linked label in a directory is useful for discovery, but is not itself
 * evidence that the directory contains the rule. */
export function indexProse(text: string): string {
  let out = "";
  let pos = 0;
  for (const link of scanMarkdownLinks(text)) {
    out += text.slice(pos, link.start) + " ";
    pos = link.end;
  }
  return pos === 0 ? text : out + text.slice(pos);
}

export interface DocumentLink {
  file: string;
  fragment?: string;
  start: number;
  end: number;
}

export interface CheckableLink {
  file: string;
  isDir: boolean;
}

interface ParsedRelativeLink extends DocumentLink {
  target: string;
}

function* parseRelativeLinks(
  root: string,
  file: string,
  text: string,
): Generator<ParsedRelativeLink> {
  for (const match of scanMarkdownLinks(text)) {
    // Split before decoding so a literal %23 in a filename survives.
    const [targetPath, rawFragment] = match.rawTarget.split("#", 2);
    const raw = targetPath.split("?", 1)[0];
    if (!raw) continue;
    let target: string;
    try {
      target = decodeURIComponent(raw);
    } catch {
      continue; // A malformed escape invalidates only this destination.
    }
    if (/^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(target) || target.includes("\0"))
      continue;
    const resolved = path.resolve(path.dirname(file), target);
    const rel = path.relative(root, resolved);
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
      let fragment: string | undefined;
      try {
        if (rawFragment) fragment = decodeURIComponent(rawFragment);
      } catch {
        // An invalid fragment doesn't invalidate the path itself.
      }
      yield {
        file: resolved,
        target,
        fragment,
        start: match.start,
        end: match.end,
      };
    }
  }
}

/** Extract structured project-local Markdown edges for discovery and recall. */
export function* documentLinks(
  root: string,
  file: string,
  text: string,
): Generator<DocumentLink> {
  for (const link of parseRelativeLinks(root, file, text)) {
    if (!MARKDOWN_EXT.has(path.extname(link.target).toLowerCase())) continue;
    yield {
      file: link.file,
      fragment: link.fragment,
      start: link.start,
      end: link.end,
    };
  }
}

/** Extract project-local Markdown destination paths (legacy string generator). */
export function* linkedPaths(
  root: string,
  file: string,
  text: string,
): Generator<string> {
  for (const link of documentLinks(root, file, text)) yield link.file;
}

/** Extract project-local Markdown links (and optionally trailing-`/` directory
 * links when hygiene checks are enabled) for `checkKnowledge`. */
export function* checkableLinks(
  root: string,
  file: string,
  text: string,
  includeDirs = false,
): Generator<CheckableLink> {
  for (const link of parseRelativeLinks(root, file, text)) {
    const isDir = link.target.endsWith("/");
    if (isDir) {
      if (includeDirs) yield { file: link.file, isDir: true };
      continue;
    }
    if (!MARKDOWN_EXT.has(path.extname(link.target).toLowerCase())) continue;
    yield { file: link.file, isDir: false };
  }
}

/** Check the route the ordinary walker could take, without listing its siblings. */
function directSource(
  root: string,
  rel: string,
  ignored: IgnoreChecker,
): DiscoveredDoc["origin"] | undefined {
  if (relPosix(root, path.resolve(root, rel)) !== rel) return;
  const parts = rel.split("/");
  if (parts.length === 1) {
    if (ROOT_README.test(rel) || rel === "AGENTS.md" || rel === "CLAUDE.md")
      return "root";
    return;
  }
  if (!MARKDOWN_EXT.has(path.extname(rel).toLowerCase())) return;
  const knowledge = KNOWLEDGE_PATH.test(rel);
  if (!knowledge && parts[0] !== "doc" && parts[0] !== "docs") return;
  const base = knowledge ? 2 : 1;

  // walk checks each traversed directory, including the scan root's real path.
  // An alias must not leave the project and later re-enter through another link.
  let realParent = "";
  for (let i = base; i < parts.length; i++) {
    const dir = parts.slice(0, i).join("/");
    const name = path.basename(dir);
    if (
      EXCLUDED_DIRS.has(name) ||
      (name.startsWith(".") && name !== ".trellis")
    )
      return;
    try {
      if (!knowledge && i > base && ignored(path.posix.join(realParent, name)))
        return;
      const relative = relPosix(root, fs.realpathSync(path.join(root, dir)));
      if (
        relative === ".." ||
        relative.startsWith("../") ||
        path.isAbsolute(relative)
      )
        return;
      realParent = relative;
    } catch {
      return;
    }
  }
  if (!knowledge && ignored(path.posix.join(realParent, path.basename(rel))))
    return;
  return knowledge ? "trellis" : "docs";
}

/** Validate a recorded location against today's sources. Older indirect refs
 * without a usable route can use an existing scan or fresh discovery. */
export function locateDocRefs(
  root: string,
  git: boolean,
  warnings: MemWarning[],
  discovery?: DocDiscovery,
  options: DiscoverDocsOptions = {},
): DocSources {
  const currentOnly = options.currentOnly === true;
  const ignored = gitIgnoreChecker(root, git, warnings);
  const unverified = new Set<string>();
  let legacy = discovery;
  function seedLinksTo(seed: string, abs: string): boolean {
    const origin = directSource(root, seed, ignored);
    if (!origin) return false;
    const from = inspectDoc(
      root,
      path.join(root, seed),
      origin,
      ignored,
      warnings,
    );
    if (
      !from ||
      (currentOnly &&
        (isHistoricalPath(seed) || isHistoricalPath(from.relPath)))
    )
      return false;
    const text = readDocText(root, from.filePath, warnings);
    if (text === undefined) return false;
    for (const linked of documentLinks(root, from.filePath, text)) {
      if (linked.file === abs) return true;
    }
    return false;
  }
  function find(rel: string, route: DocRoute = {}): DiscoveredDoc | undefined {
    const target = path.resolve(root, rel);
    if (
      relPosix(root, target) !== rel ||
      rel.startsWith("../") ||
      path.isAbsolute(rel)
    )
      return;
    const doc = inspectDoc(root, target, "link", ignored, warnings);
    if (
      !doc ||
      (currentOnly && (isHistoricalPath(rel) || isHistoricalPath(doc.relPath)))
    )
      return;
    const direct =
      directSource(root, rel, ignored) ??
      (doc.alias ? directSource(root, doc.relPath, ignored) : undefined);
    if (direct) return { ...doc, origin: direct };

    // Discovery emits canonical paths. Keep the lexical spelling when it was
    // a symlink so a previously valid route can be checked without a scan.
    const source = route.alias ?? rel;
    const abs = path.resolve(root, source);
    if (
      relPosix(root, abs) === source &&
      !source.startsWith("../") &&
      (abs === target || allowedDocPath(root, abs) === doc.filePath)
    ) {
      const aliasOrigin = route.alias && directSource(root, source, ignored);
      if (aliasOrigin) return { ...doc, origin: aliasOrigin };
      if (route.linkedFrom && seedLinksTo(route.linkedFrom, abs)) return doc;
    }
    // A legacy ref has no recorded edge. A different current seed may also
    // admit the same document after its original edge moves.
    if (!legacy) {
      legacy = discoverDocs(root, options);
      warnings.push(...legacy.warnings);
    }
    const found = legacy.docs.find((item) => item.filePath === doc.filePath);
    if (
      !found &&
      legacy.warnings.some(
        (w) =>
          w.code === "doc-search-incomplete" ||
          w.code === "doc-unreadable" ||
          w.code === "doc-ignore-unavailable",
      )
    ) {
      unverified.add(rel);
    }
    return found;
  }
  return { root, find, unverified };
}

export function discoverDocs(
  start: string,
  options: DiscoverDocsOptions = {},
): DocDiscovery {
  return scanDocuments(start, options);
}

export interface ScanVisitContext {
  root: string;
  ignored: IgnoreChecker;
}

/** Process each document while collecting its outgoing links. Only direct
 * sources can admit a new file into the result set. */
export function scanDocuments(
  start: string,
  options: ScanDocumentsOptions,
  visit?: (
    doc: DiscoveredDoc,
    text: string,
    links: readonly DocumentLink[],
    ctx: ScanVisitContext,
  ) => void,
): DocDiscovery {
  const { root, git } = resolveProjectRoot(start);
  const currentOnly = options.currentOnly === true;
  const warnings: MemWarning[] = [];
  const ignored = gitIgnoreChecker(root, git, warnings);
  const visitCtx: ScanVisitContext = { root, ignored };
  const docs: DiscoveredDoc[] = [];
  const seen = new Set<string>();
  const visited = new Set<string>();
  const pending = new Map<string, string>();
  let interrupted = false;
  let scope: string | undefined;

  if (options.path !== undefined) {
    if (
      !options.path.trim() ||
      path.isAbsolute(options.path) ||
      path.win32.isAbsolute(options.path) ||
      options.path.includes("\0")
    )
      throw new Error(
        "Document path must be relative and stay within the project.",
      );
    const absolute = path.resolve(root, options.path);
    const relative = path.relative(root, absolute);
    if (
      relative === ".." ||
      relative.startsWith(".." + path.sep) ||
      path.isAbsolute(relative)
    )
      throw new Error("Document path must stay within the project.");
    if (!fs.existsSync(absolute))
      throw new Error("Document path does not exist: " + options.path);
    scope = fs.realpathSync(absolute);
    const scoped = relPosix(root, scope);
    if (scoped === ".." || scoped.startsWith("../") || path.isAbsolute(scoped))
      throw new Error("Document path must stay within the project.");
  }

  function stop(abs: string): boolean {
    if (interrupted) return true;
    if (!options.cancelled?.(relPosix(root, abs))) return false;
    interrupted = true;
    warnings.push({
      code: "doc-search-incomplete",
      message: `Document scan cancelled at ${relPosix(root, abs)}. Run mem recall again to search the full project.`,
    });
    return true;
  }

  function consider(
    abs: string,
    origin: DiscoveredDoc["origin"],
    linkedFrom?: string,
  ): void {
    if (seen.has(abs)) return;
    const doc = inspectDoc(root, abs, origin, ignored, warnings);
    if (!doc || seen.has(doc.filePath)) return;
    if (currentOnly && isHistoricalPath(doc.relPath)) return;
    if (
      scope &&
      doc.filePath !== scope &&
      !doc.filePath.startsWith(scope + path.sep)
    )
      return;
    if (linkedFrom) doc.linkedFrom = linkedFrom;
    seen.add(doc.filePath);
    docs.push(doc);
    options.onDoc?.(doc);
    if (options.skipRead?.(doc)) return;
    if ((linkedFrom || scope) && !visit) return;
    const text = readDocText(root, doc.filePath, warnings);
    if (text === undefined) return;
    const links = [...documentLinks(root, doc.filePath, text)];
    if (!linkedFrom && !scope) {
      for (const link of links) {
        if (!seen.has(link.file) && !pending.has(link.file)) {
          pending.set(link.file, doc.alias ?? doc.relPath);
        }
      }
    }
    visit?.(doc, text, links, visitCtx);
  }

  if (options.path !== undefined && scope !== undefined) {
    const absolute = path.resolve(root, options.path);
    const scoped = relPosix(root, scope);
    if (fs.statSync(absolute).isDirectory()) {
      for (const file of walk(
        root,
        absolute,
        visited,
        ignored,
        warnings,
        stop,
        KNOWLEDGE_PATH.test(scoped + "/"),
        currentOnly,
      )) {
        consider(file, "docs");
      }
    } else if (!stop(absolute)) {
      consider(absolute, "docs");
    }
    return { root, git, docs, warnings };
  }

  function scan(dir: string, knowledge: boolean): void {
    const abs = path.join(root, dir);
    if (interrupted || !fs.existsSync(abs)) return;
    for (const file of walk(
      root,
      abs,
      visited,
      ignored,
      warnings,
      stop,
      knowledge,
      currentOnly,
    )) {
      consider(file, knowledge ? "trellis" : "docs");
    }
  }
  for (const sub of currentOnly
    ? ["spec", "research"]
    : ["spec", "research", "workspace"])
    scan(".trellis/" + sub, true);
  if (!interrupted) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(root);
    } catch {
      warnings.push({
        code: "doc-unreadable",
        message:
          "Project root could not be scanned; check access and recall again",
      });
    }
    const files = names.filter(
      (name) =>
        ROOT_README.test(name) || name === "AGENTS.md" || name === "CLAUDE.md",
    );
    ignored.prime(files);
    for (const name of files) {
      const file = path.join(root, name);
      if (stop(file)) break;
      consider(file, "root");
    }
  }
  for (const dir of ["docs", "doc"]) scan(dir, false);
  if (!interrupted) {
    const links = [...pending.keys()].filter(
      (file) => !seen.has(file) && fs.existsSync(file),
    );
    ignored.prime(
      links.flatMap((file) => {
        const real = allowedDocPath(root, file);
        const rel = real && relPosix(root, real);
        return rel && !KNOWLEDGE_PATH.test(rel) ? [rel] : [];
      }),
    );
    for (const file of links) {
      if (stop(file)) break;
      consider(file, "link", pending.get(file));
    }
  }
  return { root, git, docs, warnings };
}
