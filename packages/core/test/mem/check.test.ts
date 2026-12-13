import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkKnowledge, readMemRefs, recallMem } from "../../src/mem/index.js";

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
