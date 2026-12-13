import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi, afterEach, describe, expect, it } from "vitest";
import { buildRefreshPlan, runRefresh } from "../../src/commands/refresh.js";
import { collectTrellisScriptTemplates } from "../../src/templates/extract.js";
import {
  hashContent,
  writeManifest,
} from "../../src/utils/managed-manifest.js";

const tempDirs: string[] = [];

function project(): string {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "mini-trellis-refresh-"));
  tempDirs.push(cwd);
  return cwd;
}

afterEach(() => {
  for (const cwd of tempDirs.splice(0))
    fs.rmSync(cwd, { recursive: true, force: true });
});

describe("refresh", () => {
  it("restores original scripts on a failed refresh without touching session data", () => {
    const cwd = project();
    const files = [...collectTrellisScriptTemplates().keys()];
    const binding = ".trellis/.runtime/plan-sessions/codex/fixture.json";
    const manifest: Record<string, string> = {};
    for (const file of [files[0], files[1], binding]) {
      fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
      fs.writeFileSync(path.join(cwd, file), "before");
      if (file !== binding) manifest[file] = hashContent("before");
    }
    writeManifest(cwd, { version: 1, files: manifest });
    const rename = fs.renameSync;
    let interrupted = false;
    const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (!interrupted && to === path.join(cwd, files[1])) {
        interrupted = true;
        throw new Error("fixture failure");
      }
      rename(from, to);
    });
    try {
      expect(() => runRefresh({ cwd })).toThrow("fixture failure");
    } finally {
      spy.mockRestore();
    }
    for (const file of [files[0], files[1], binding])
      expect(fs.readFileSync(path.join(cwd, file), "utf8")).toBe("before");
  });
  it("updates a previously managed asset and leaves an unclaimed edit alone", () => {
    const cwd = project();
    const templates = collectTrellisScriptTemplates();
    const [relative, current] = [...templates.entries()][0];
    const filePath = path.join(cwd, ...relative.split("/"));
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "old template\n");
    writeManifest(cwd, {
      version: 1,
      files: { [relative]: hashContent("old template\n") },
    });

    const report = buildRefreshPlan(cwd, []);
    expect(report.items.find((item) => item.path === relative)?.action).toBe(
      "update",
    );

    fs.writeFileSync(filePath, "user edit\n");
    const conflict = buildRefreshPlan(cwd, []);
    expect(conflict.items.find((item) => item.path === relative)?.action).toBe(
      "conflict",
    );
    expect(current.length).toBeGreaterThan(0);
  });

  it("removes a retired task-engine module and leaves it during dry-run", () => {
    const cwd = project();
    const rel = ".trellis/scripts/common/task_store.py";
    const filePath = path.join(cwd, rel);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "retired\n");

    const dry = runRefresh({ cwd, dryRun: true });
    expect(dry.items.find((item) => item.path === rel)?.action).toBe("remove");
    expect(fs.existsSync(filePath)).toBe(true);

    runRefresh({ cwd });
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it("does not write during dry-run", () => {
    const cwd = project();
    const report = runRefresh({ cwd, dryRun: true, json: true });
    expect(report.items.some((item) => item.action === "add")).toBe(true);
    expect(fs.existsSync(path.join(cwd, ".trellis/scripts"))).toBe(false);
  });
});
