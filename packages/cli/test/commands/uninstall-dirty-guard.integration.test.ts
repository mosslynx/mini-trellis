/**
 * Integration tests for the uninstall uncommitted-data guard (audit 🔴-7).
 *
 * `trellis uninstall` deletes the whole .trellis/ tree — including
 * user-authored specs, task PRDs, and journals — with no backup. When those
 * hold uncommitted work, a scripted `--yes` run must fail closed rather than
 * silently destroy them.
 *
 * Uses real git + real python (no child_process mock) because the guard
 * shells out to `git status` and init shells out to `python3 --version`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import inquirer from "inquirer";

vi.mock("figlet", () => ({
  default: { textSync: vi.fn(() => "TRELLIS") },
}));
vi.mock("inquirer", () => ({
  default: { prompt: vi.fn() },
}));

import { hashContent } from "../../src/utils/managed-manifest.js";
import { init } from "../../src/commands/init.js";
import {
  uninstall,
  collectUncommittedTrellisData,
} from "../../src/commands/uninstall.js";

function has(cmd: string, args: string[]): boolean {
  try {
    execFileSync(cmd, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const canRun = has("git", ["--version"]) && has(process.platform==="win32"?"python":"python3", ["--version"]);

// eslint-disable-next-line @typescript-eslint/no-empty-function
const noop = () => {};

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
}

describe.skipIf(!canRun)("uninstall uncommitted-data guard", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "trellis-dirty-")),
    );
    git(tmpDir, "init", "-q", "-b", "main");
    git(tmpDir, "config", "user.email", "t@example.com");
    git(tmpDir, "config", "user.name", "Test");
    vi.spyOn(process, "cwd").mockReturnValue(tmpDir);
    vi.spyOn(console, "log").mockImplementation(noop);
    vi.spyOn(console, "warn").mockImplementation(noop);
    vi.spyOn(console, "error").mockImplementation(noop);
    vi.mocked(inquirer.prompt).mockResolvedValue({ proceed: true });
    Object.defineProperty(process.stdin, "isTTY", {
      configurable: true,
      value: true,
    });
    delete process.env.TRELLIS_ALLOW_DIRTY_UNINSTALL;
    await init({ yes: true, claude: true, force: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.TRELLIS_ALLOW_DIRTY_UNINSTALL;
  });

  it("detects a newly added spec file once the tree is committed", () => {
    // Commit the init'd tree first so git reports the new file individually
    // (an entirely-untracked .trellis collapses to the dir name instead).
    git(tmpDir, "add", "-A");
    git(tmpDir, "commit", "-q", "-m", "trellis");

    const specFile = path.join(tmpDir, ".trellis", "spec", "my-rules.md");
    fs.mkdirSync(path.dirname(specFile), { recursive: true });
    fs.writeFileSync(specFile, "my custom spec");

    const dirty = collectUncommittedTrellisData(tmpDir);
    expect(dirty.some((p) => p.includes("spec/my-rules.md"))).toBe(true);
  });

  it.each([false, true])(
    "protects a new native plan even when ignored (%s)",
    (ignored) => {
      git(tmpDir, "add", "-A");
      git(tmpDir, "commit", "-q", "-m", "installed");
      if (ignored)
        fs.appendFileSync(path.join(tmpDir, ".gitignore"), "\n.trellis/\n");
      const work = path.join(tmpDir, ".trellis/work");
      fs.mkdirSync(work);
      fs.writeFileSync(path.join(work, "only-copy.md"), "# Original plan\n");
      expect(
        collectUncommittedTrellisData(tmpDir).some((rel) =>
          rel.startsWith(".trellis/work/"),
        ),
      ).toBe(true);
    },
  );

  it("finds the only native plan when the whole untracked .trellis directory is ignored", () => {
    const project = fs.mkdtempSync(path.join(tmpDir, "ignored-"));
    git(project, "init", "-q");
    fs.writeFileSync(path.join(project, ".gitignore"), ".trellis/\n");
    const rel = ".trellis/work/支付一/findings.md";
    fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true });
    fs.writeFileSync(path.join(project, rel), "# 支付\n");
    expect(collectUncommittedTrellisData(project)).toContain(rel);
  });

  it("protects ignored in-place material without a session binding and skips exact starter files", async () => {
    const project = fs.mkdtempSync(path.join(tmpDir, "in-place-"));
    git(project, "init", "-q");
    vi.mocked(process.cwd).mockReturnValue(project);
    fs.writeFileSync(path.join(project, ".gitignore"), ".trellis/\n");
    await init({ yes: true, codex: true, force: true });
    const originals = [
      ".trellis/research/current.md",
      ".trellis/drafts/已选 计划.MD",
      "docs/outside.md",
    ];
    for (const rel of originals) {
      fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true });
      fs.writeFileSync(path.join(project, rel), "user-owned");
    }
    const dirty = collectUncommittedTrellisData(project);
    expect(dirty).toEqual(expect.arrayContaining(originals.slice(0, 2)));
    expect(dirty).not.toContain("docs/outside.md");
    expect(dirty).not.toContain(".trellis/research/README.md");
    fs.appendFileSync(
      path.join(project, ".trellis/research/README.md"),
      "local rule",
    );
    expect(collectUncommittedTrellisData(project)).toContain(
      ".trellis/research/README.md",
    );
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    await expect(uninstall({ yes: true })).rejects.toThrow("process.exit(1)");
    for (const rel of originals)
      expect(fs.readFileSync(path.join(project, rel), "utf8")).toBe(
        "user-owned",
      );
  });

  it.each(["tasks/old.md", "tasks/receipt.bin", "index.md"])(
    "protects ignored local data %s",
    (name) => {
      fs.appendFileSync(path.join(tmpDir, ".gitignore"), "\n.trellis/\n");
      const rel = ".trellis/" + name;
      fs.mkdirSync(path.dirname(path.join(tmpDir, rel)), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, rel), "local");
      expect(collectUncommittedTrellisData(tmpDir)).toContain(rel);
    },
  );

  it("protects an in-place plan even without Git metadata", () => {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "non-git-plan-"));
    try {
      const dir = path.join(project, ".trellis", "retained");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "scope.md"), "only copy");
      expect(collectUncommittedTrellisData(project)).toContain(
        ".trellis/retained/scope.md",
      );
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  });

  it("reports nothing once the .trellis tree is committed", () => {
    git(tmpDir, "add", "-A");
    git(tmpDir, "commit", "-q", "-m", "trellis");
    expect(collectUncommittedTrellisData(tmpDir)).toEqual([]);
  });

  it("refuses --yes uninstall while user data is uncommitted, leaving .trellis intact", async () => {
    const specFile = path.join(tmpDir, ".trellis", "spec", "my-rules.md");
    fs.mkdirSync(path.dirname(specFile), { recursive: true });
    fs.writeFileSync(specFile, "unsaved work");

    const exitSpy = vi
      .spyOn(process, "exit")
      .mockImplementation(((code?: number) => {
        throw new Error(`process.exit(${code ?? 0})`);
      }) as never);

    await expect(uninstall({ yes: true })).rejects.toThrow("process.exit(1)");
    expect(exitSpy).toHaveBeenCalledWith(1);
    // Nothing was deleted — the spec and the tree survive.
    expect(fs.existsSync(specFile)).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".trellis"))).toBe(true);
  });

  it("defaults to cancelling interactive removal and keeps ignored plans", async () => {
    const plan = path.join(tmpDir, ".trellis", "work", "only-copy.md");
    fs.mkdirSync(path.dirname(plan), { recursive: true });
    fs.writeFileSync(plan, "# Original plan\n");
    fs.appendFileSync(path.join(tmpDir, ".gitignore"), "\n.trellis/work/\n");
    vi.mocked(inquirer.prompt).mockResolvedValue({ proceed: false });

    await uninstall();

    expect(inquirer.prompt).toHaveBeenLastCalledWith([
      expect.objectContaining({ name: "proceed", default: false }),
    ]);
    expect(fs.readFileSync(plan, "utf8")).toBe("# Original plan\n");
  });

  it("TRELLIS_ALLOW_DIRTY_UNINSTALL=1 overrides the guard", async () => {
    const specFile = path.join(tmpDir, ".trellis", "spec", "my-rules.md");
    fs.mkdirSync(path.dirname(specFile), { recursive: true });
    fs.writeFileSync(specFile, "unsaved work");
    process.env.TRELLIS_ALLOW_DIRTY_UNINSTALL = "1";

    await uninstall({ yes: true });

    // Override honored — the tree is removed.
    expect(fs.existsSync(path.join(tmpDir, ".trellis"))).toBe(false);
  });

  it("committed user data does not block --yes uninstall", async () => {
    git(tmpDir, "add", "-A");
    git(tmpDir, "commit", "-q", "-m", "trellis");

    await uninstall({ yes: true });

    expect(fs.existsSync(path.join(tmpDir, ".trellis"))).toBe(false);
  });

  it("P0-1: protects unknown user files under .trellis/scripts/ including __pycache__/notes.md and manifest-injected paths", async () => {
    git(tmpDir, "add", "-A");
    git(tmpDir, "commit", "-q", "-m", "trellis");

    const notesPath = path.join(tmpDir, ".trellis", "scripts", "notes.md");
    const pycacheNotesPath = path.join(
      tmpDir,
      ".trellis",
      "scripts",
      "__pycache__",
      "notes.md",
    );
    fs.writeFileSync(notesPath, "# Custom user notes inside scripts/\n");
    fs.mkdirSync(path.dirname(pycacheNotesPath), { recursive: true });
    fs.writeFileSync(pycacheNotesPath, "# Custom user notes inside __pycache__/\n");

    // Injecting an unknown script path into manifest.files must NOT bypass the dirty guard.
    const manifestPath = path.join(
      tmpDir,
      ".trellis",
      ".mini-trellis-manifest.json",
    );
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      version: number;
      files: Record<string, string>;
    };
    manifest.files[".trellis/scripts/notes.md"] = hashContent(
      "# Custom user notes inside scripts/\n",
    );
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const dirty = collectUncommittedTrellisData(tmpDir, manifest);
    expect(dirty).toContain(".trellis/scripts/notes.md");
    expect(dirty).toContain(".trellis/scripts/__pycache__/notes.md");

    const exitSpy = vi
      .spyOn(process, "exit")
      .mockImplementation(((code?: number) => {
        throw new Error(`process.exit(${code ?? 0})`);
      }) as never);

    await expect(uninstall({ yes: true })).rejects.toThrow("process.exit(1)");
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(fs.readFileSync(notesPath, "utf8")).toBe(
      "# Custom user notes inside scripts/\n",
    );
    expect(fs.readFileSync(pycacheNotesPath, "utf8")).toBe(
      "# Custom user notes inside __pycache__/\n",
    );
  });

  it("P0-2: classic uninstall refuses to follow external .agents symlink for Pi skills", async () => {
    const project = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "trellis-pi-link-")),
    );
    const outside = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "trellis-outside-")),
    );
    try {
      const outsideSkill = path.join(
        outside,
        "skills",
        "mini-trellis-remember",
        "SKILL.md",
      );
      fs.mkdirSync(path.dirname(outsideSkill), { recursive: true });
      fs.writeFileSync(outsideSkill, "# Outside skill — must survive\n");

      fs.mkdirSync(path.join(project, ".trellis"), { recursive: true });
      fs.writeFileSync(
        path.join(project, ".trellis", ".mini-trellis-manifest.json"),
        JSON.stringify({ version: 1, files: {} }),
      );
      fs.mkdirSync(path.join(project, ".pi"), { recursive: true });
      fs.writeFileSync(
        path.join(project, ".pi", "settings.json"),
        JSON.stringify({ extensions: ["./extensions/mini-trellis/index.ts"] }),
      );
      fs.symlinkSync(
        outside,
        path.join(project, ".agents"),
        process.platform === "win32" ? "junction" : "dir",
      );

      vi.mocked(process.cwd).mockReturnValue(project);
      await expect(uninstall({ yes: true })).rejects.toThrow(
        /escapes project root/i,
      );
      expect(fs.readFileSync(outsideSkill, "utf8")).toBe(
        "# Outside skill — must survive\n",
      );
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("P1-1: classic Claude uninstall preserves unowned empty .agents/skills and .agents", async () => {
    git(tmpDir, "add", "-A");
    git(tmpDir, "commit", "-q", "-m", "trellis");

    const unownedSkills = path.join(tmpDir, ".agents", "skills");
    fs.mkdirSync(unownedSkills, { recursive: true });

    await uninstall({ yes: true });

    expect(fs.existsSync(path.join(tmpDir, ".trellis"))).toBe(false);
    expect(fs.existsSync(unownedSkills)).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".agents"))).toBe(true);
  });
});
