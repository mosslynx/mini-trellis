import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  checkKnowledge,
  discoverDocs,
  readMemRefs,
  recallMem,
} from "../../src/mem/index.js";
import { linkedPaths } from "../../src/mem/docs.js";

let cwd: string;
beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-check-"));
  fs.mkdirSync(path.join(cwd, ".trellis"));
});
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }));
function write(name: string, body: string): void {
  const file = path.join(cwd, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}
it("reports local broken links, duplicate files, expiring rules and tentative conflicts without quoting values", () => {
  write(
    ".trellis/spec/expiry.md",
    "---\nstatus: active\nreview_by: 2020-02-29\n---\n有效期限：7 days\n[missing](missing.md)\n[exists](<中文 name.md>)\n[external](https://example.org/page.md)\n~~~\n[example](skip.md)\n~~~",
  );
  write(".trellis/spec/中文 name.md", "有效期限：30 days");
  write("docs/draft.md", "status: proposed\n有效期限：60 days");
  write("docs/old.md", "status: deprecated\n有效期限：100 days");
  write("docs/one.md", "same body");
  write("docs/two.md", "same body\n");
  write("docs/legacy/old.md", "[skip](hidden.md)");
  write(".trellis/workspace/u/journal-1.md", "[skip](else.md)");
  const summary = checkKnowledge(cwd);
  expect(summary.incomplete).toBe(false);
  expect(summary.counts).toEqual({
    spec: 2,
    research: 0,
    journals: 1,
    documents: 6,
  });
  expect(summary.issues.map((i) => i.kind).sort()).toEqual([
    "broken-link",
    "conflict-candidate",
    "duplicate",
    "review-due",
    "unconfirmed",
  ]);
  expect(JSON.stringify(summary)).not.toContain(" days");
  expect(
    checkKnowledge(cwd, "docs")
      .issues.map((i) => i.kind)
      .sort(),
  ).toEqual(["duplicate", "unconfirmed"]);
  expect(() => checkKnowledge(cwd, "../outside")).toThrow();
});
it("flags replacement cycles, missing targets and invalid review dates", () => {
  write("docs/a.md", "superseded_by: docs/b.md");
  write("docs/b.md", "superseded_by: docs/a.md");
  write("docs/c.md", "superseded_by: docs/missing.md");
  write("docs/d.md", "review_by: 2026-02-30");
  const { issues } = checkKnowledge(cwd);
  expect(issues.map((i) => i.detail)).toEqual(
    expect.arrayContaining(["cycle", "missing-target"]),
  );
  expect(issues.some((i) => i.kind === "invalid-date")).toBe(true);
});
it("prefers a task reference then current spec, retains tentative states on read and never widens a scope", () => {
  const notes = [
    ["docs/dead.md", "deprecated"],
    ["docs/idea.md", "proposed"],
    ["docs/plan.md", "planned"],
    [".trellis/research/topic.md", "implemented"],
    [".trellis/spec/current.md", "active"],
    ["docs/referenced.md", ""],
  ];
  for (const [p, status] of notes)
    write(
      p,
      (status ? "---\nstatus: " + status + "\n---\n" : "") +
        "# Billing\nnebula420 rule",
    );
  const options = {
    cwd,
    query: "nebula420",
    source: "docs" as const,
    limit: 10,
    maxChars: 20000,
    preferredPaths: ["docs/referenced.md"],
  };
  const hits = recallMem(options).hits;
  expect(hits.map((h) => h.path).slice(0, 3)).toEqual([
    "docs/referenced.md",
    ".trellis/spec/current.md",
    ".trellis/research/topic.md",
  ]);
  expect(hits.at(-1)?.status).toBe("deprecated");
  const reads = readMemRefs({
    cwd,
    refs: hits.map((h) => h.ref),
    maxChars: 20000,
  });
  expect(reads.reads.map((r) => r.status)).toEqual(hits.map((h) => h.status));
  expect(
    recallMem({ ...options, path: "docs/plan.md" }).hits.map((h) => h.status),
  ).toEqual(["planned"]);
});
it("ranks a document in the working module above an equally relevant peer", () => {
  write("docs/a/first.md", "orbit42");
  write("docs/b/second.md", "orbit42");
  expect(
    recallMem({
      cwd: path.join(cwd, "docs/b"),
      query: "orbit42",
      source: "docs",
    }).hits[0].path,
  ).toBe("docs/b/second.md");
});

it("marks docs/archive and doc/archive as archived and excludes them from current-only search and checks", () => {
  write("docs/specs/active.md", "# Active\nphoenix900 current rule\n");
  write(
    "docs/archive/old-report.md",
    `# Archived\nphoenix900 archived docs\n[broken](missing.md)\n${"x".repeat(25 * 1024)}`,
  );
  write(
    "doc/archive/old-spec-v1.md",
    `# Old (DEPRECATED)\nphoenix900 archived doc\n${"y".repeat(25 * 1024)}`,
  );
  write(
    ".trellis/research/archive/legacy.md",
    "# Legacy\nphoenix900 archived research\n",
  );

  const all = discoverDocs(cwd);
  const byPath = new Map(all.docs.map((d) => [d.relPath, d.archived]));
  expect(byPath.get("docs/specs/active.md")).toBe(false);
  expect(byPath.get("docs/archive/old-report.md")).toBe(true);
  expect(byPath.get("doc/archive/old-spec-v1.md")).toBe(true);
  expect(byPath.get(".trellis/research/archive/legacy.md")).toBe(true);

  const active = recallMem({ cwd, query: "phoenix900", source: "docs" });
  expect(active.hits.map((h) => h.path)).toEqual(["docs/specs/active.md"]);

  const report = checkKnowledge(cwd, undefined, { hygiene: true });
  expect(report.counts.documents).toBe(1);
  expect(report.issues).toEqual([]);
});

it("keeps classic checkKnowledge identical by default and enables opt-in hygiene checks only when requested", () => {
  write(
    "AGENTS.md",
    [
      "# Project",
      "- Active: [`docs/specs/asset-spec-v2.md`](docs/specs/asset-spec-v2.md)",
      "- Broken: [`docs/specs/missing.md`](docs/specs/missing.md)",
    ].join("\n"),
  );
  write(
    "docs/specs/asset-spec-v1.md",
    `# Asset Spec v1 (SUPERSEDED — 已废止)\n\n${"a".repeat(25 * 1024)}`,
  );
  write(
    "docs/specs/asset-spec-v2.md",
    [
      "# 现行美术与动态素材规格 v2",
      "",
      "> **状态**：**Active（现行有效）**",
      "> **取代文档**：[`docs/specs/asset-spec-v1.md`](./asset-spec-v1.md)（已标为 `SUPERSEDED`）。",
      "",
      "## 规则",
      "Clean healthy spec.",
    ].join("\n"),
  );
  write("docs/specs/art-bible-v2-2d-cel.md", "# Art Bible v2.0\n\nHealthy.\n");
  write("docs/specs/solo-v1.md", "# Solo v1\n\nNo newer sibling.\n");
  write("docs/specs/api-v2.md", "# API v2\n");
  write("docs/specs/api-v10.md", "# API v10\n");
  write("docs/specs/marked-zh.md", "# 旧规范\n\n> **状态**：已废弃\n");
  write(
    "docs/specs/marked-frontmatter.md",
    "---\nstatus: deprecated\n---\n# Old FM\n",
  );
  write(
    "doc/specs/marked-banner.md",
    "# Legacy\n\n> **⚠️ DEPRECATED**: replaced.\n",
  );
  write("docs/stage6-wave4-report.md", `# Report\n\n${"r".repeat(25 * 1024)}`);
  write(
    ".trellis/research/frontend-architecture.md",
    `# Frontend\n\n${"f".repeat(25 * 1024)}`,
  );
  write("doc/long-notes.md", `${"line\n".repeat(401)}`);
  write("docs/active-link.md", "See [gone](./nope.md).\n");
  write("README.md", `# Root\n\n${"z".repeat(25 * 1024)}`);

  const classic = checkKnowledge(cwd);
  const explicitOff = checkKnowledge(cwd, undefined, { hygiene: false });
  expect(classic).toEqual(explicitOff);
  expect(classic.issues.map((i) => [i.kind, i.path, i.detail])).toEqual([
    ["broken-link", "AGENTS.md", "docs/specs/missing.md"],
    ["broken-link", "docs/active-link.md", "docs/nope.md"],
  ]);

  const report = checkKnowledge(cwd, undefined, { hygiene: true });
  const byKind = (kind: string) =>
    report.issues.filter((i) => i.kind === kind);

  expect(byKind("broken-link").map((i) => [i.path, i.detail])).toEqual([
    ["AGENTS.md", "docs/specs/missing.md"],
    ["docs/active-link.md", "docs/nope.md"],
  ]);

  expect(
    byKind("oversized-doc")
      .map((i) => i.path)
      .sort(),
  ).toEqual([
    ".trellis/research/frontend-architecture.md",
    "doc/long-notes.md",
    "docs/specs/asset-spec-v1.md",
    "docs/stage6-wave4-report.md",
  ]);
  for (const issue of byKind("oversized-doc"))
    expect(issue.detail).toContain("docs/archive/");

  // Scoped --path check agrees with full scan on versioned siblings and oversized docs.
  const scoped = checkKnowledge(cwd, "docs/specs/asset-spec-v1.md", {
    hygiene: true,
  });
  expect(scoped.issues.map((i) => [i.kind, i.related]).sort()).toEqual([
    ["deprecated-spec", "docs/specs/asset-spec-v2.md"],
    ["oversized-doc", undefined],
  ]);

  // Single-pass `onDoc` sink reports every discovered doc without a second scan.
  const seenDocs: string[] = [];
  const withSink = checkKnowledge(cwd, undefined, {
    hygiene: true,
    onDoc: (doc) => seenDocs.push(doc.relPath),
  });
  expect(withSink).toEqual(report);
  expect(seenDocs).toEqual(discoverDocs(cwd).docs.map((d) => d.relPath));

  expect(
    byKind("deprecated-spec")
      .map((i) => ({ path: i.path, related: i.related }))
      .sort((a, b) => a.path.localeCompare(b.path)),
  ).toEqual([
    { path: "doc/specs/marked-banner.md", related: undefined },
    { path: "docs/specs/api-v2.md", related: "docs/specs/api-v10.md" },
    {
      path: "docs/specs/asset-spec-v1.md",
      related: "docs/specs/asset-spec-v2.md",
    },
    { path: "docs/specs/marked-frontmatter.md", related: undefined },
    { path: "docs/specs/marked-zh.md", related: undefined },
  ]);

  const flaggedPaths = new Set(report.issues.map((i) => i.path));
  expect(flaggedPaths.has("docs/specs/asset-spec-v2.md")).toBe(false);
  expect(flaggedPaths.has("docs/specs/art-bible-v2-2d-cel.md")).toBe(false);
  expect(flaggedPaths.has("docs/specs/solo-v1.md")).toBe(false);
  expect(flaggedPaths.has("docs/specs/api-v10.md")).toBe(false);
  expect(flaggedPaths.has("README.md")).toBe(false);
});

it("avoids frontmatter nesting and H1 negation false positives, and validates directory and parenthesized links", () => {
  write(
    "docs/specs/nested-fm.md",
    "---\nstatus: active\nfields:\n  status: deprecated\n  deprecated: true\n---\n# Active Spec\n",
  );
  write("docs/specs/not-deprecated.md", "# Not deprecated\n\nStill current.\n");
  write(
    "docs/specs/why-deprecated.md",
    "# Why we deprecated v1\n\nActive guide.\n",
  );
  write("docs/new(1).md", "# New Guide\n");
  write("docs/new(1(2)).md", "# Nested Parens Guide\n");
  write(
    "AGENTS.md",
    [
      "# Agents",
      "- Specs dir: [specs](docs/specs/)",
      "- Missing dir: [missing](docs/missing-dir/)",
      "- Parens ok: [ok](docs/new(1).md)",
      "- Nested parens ok: [nested](docs/new(1(2)).md)",
      "- Parens broken: [broken](docs/gone(2).md)",
      "- Nested parens broken: [broken2](docs/gone(1(2)).md)",
      `- Unclosed adversarial: [ref](docs/${"a".repeat(20_000)}`,
    ].join("\n"),
  );

  // Classic default mode validates Markdown links only (not directory links).
  const classic = checkKnowledge(cwd);
  expect(
    classic.issues
      .filter((i) => i.kind === "broken-link")
      .map((i) => [i.path, i.detail]),
  ).toEqual([
    ["AGENTS.md", "docs/gone(2).md"],
    ["AGENTS.md", "docs/gone(1(2)).md"],
  ]);

  const start = Date.now();
  const report = checkKnowledge(cwd, undefined, { hygiene: true });
  expect(Date.now() - start).toBeLessThan(2000);
  expect(report.issues.filter((i) => i.kind === "deprecated-spec")).toEqual([]);
  expect(
    report.issues
      .filter((i) => i.kind === "broken-link")
      .map((i) => [i.path, i.detail]),
  ).toEqual([
    ["AGENTS.md", "docs/missing-dir/"],
    ["AGENTS.md", "docs/gone(2).md"],
    ["AGENTS.md", "docs/gone(1(2)).md"],
  ]);

  // Backwards-compatible `linkedPaths` continues yielding string destinations.
  const extracted = [
    ...linkedPaths(
      cwd,
      path.join(cwd, "AGENTS.md"),
      fs.readFileSync(path.join(cwd, "AGENTS.md"), "utf8"),
    ),
  ];
  expect(extracted).toEqual([
    path.join(cwd, "docs/new(1).md"),
    path.join(cwd, "docs/new(1(2)).md"),
    path.join(cwd, "docs/gone(2).md"),
    path.join(cwd, "docs/gone(1(2)).md"),
  ]);
});

it("handles deprecation key order, body deprecated: false, and linear-time adversarial link scanning", () => {
  write(
    "docs/specs/dep-before-active.md",
    "---\ndeprecated: true\nstatus: active\n---\n# Order A\n",
  );
  write(
    "docs/specs/active-before-dep.md",
    "---\nstatus: active\ndeprecated: true\n---\n# Order B\n",
  );
  write(
    "docs/specs/body-dep-false.md",
    "# Active Flag\n\ndeprecated: false\n> **deprecated**: false\n",
  );
  write(
    "docs/specs/fm-dep-false.md",
    "---\nstatus: active\ndeprecated: false\n---\n# Active FM\n",
  );
  write("docs/a.md", "# Target A\n");
  write("docs/new(1(2)).md", "# Nested Parens\n");

  const report = checkKnowledge(cwd, undefined, { hygiene: true });
  expect(
    report.issues
      .filter((i) => i.kind === "deprecated-spec")
      .map((i) => i.path)
      .sort(),
  ).toEqual([
    "docs/specs/active-before-dep.md",
    "docs/specs/dep-before-active.md",
  ]);

  // Linear-time scanner handles repeated unclosed `[x](` + whitespace and nested links.
  const adversarial = `${"[x](".repeat(4000)} `;
  const t0 = Date.now();
  const none = [...linkedPaths(cwd, path.join(cwd, "AGENTS.md"), adversarial)];
  expect(Date.now() - t0).toBeLessThan(500);
  expect(none).toEqual([]);

  const nested = [
    ...linkedPaths(
      cwd,
      path.join(cwd, "AGENTS.md"),
      [
        "[x]([y](docs/a.md))",
        `${"[x](".repeat(4000)} [z](docs/new(1(2)).md)`,
        '[a](<docs/a.md> "title")',
      ].join("\n"),
    ),
  ];
  expect(nested).toEqual([
    path.join(cwd, "docs/a.md"),
    path.join(cwd, "docs/new(1(2)).md"),
    path.join(cwd, "docs/a.md"),
  ]);
});
