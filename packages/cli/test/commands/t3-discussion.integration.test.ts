import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("figlet", () => ({
  default: { textSync: vi.fn(() => "mini-trellis") },
}));

import { buildDoctorReport } from "../../src/commands/doctor.js";
import { init } from "../../src/commands/init.js";
import { runMem } from "../../src/commands/mem.js";
import { migrate, needsTrellisMigration } from "../../src/commands/migrate.js";
import { buildRefreshPlan, runRefresh } from "../../src/commands/refresh.js";
import { runStatus, t3DiscussionStatus } from "../../src/commands/status.js";
import { createTask, runTaskAction } from "../../src/commands/task.js";
import { uninstall } from "../../src/commands/uninstall.js";
import { readGitHead } from "../../src/configurators/t3-discussion.js";
import {
  T3_SPEC_SYNC_SKILL_PATH,
  t3DiscussionAgentsBlock,
  t3DiscussionAgentsStarter,
  t3SpecSyncSkillContent,
} from "../../src/templates/t3-discussion/index.js";
import { setWriteMode } from "../../src/utils/file-writer.js";
import {
  MANIFEST_PATH,
  hashContent,
  inspectManifest,
  readManifest,
  writeManifest,
} from "../../src/utils/managed-manifest.js";
import { executeManagedRemovalPlan } from "../../src/utils/managed-removal.js";
import {
  TRELLIS_BLOCK_END,
  TRELLIS_BLOCK_START,
} from "../../src/utils/managed-paths.js";

function git(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env,
  }).trim();
}

function hasGit(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const tempDirs: string[] = [];

function makeTempDir(prefix = "mini-trellis-t3-"): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function writeFileRel(root: string, rel: string, content: string): void {
  const abs = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

describe.skipIf(!hasGit())("t3-discussion profile", () => {
  const noop = (): void => undefined;

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(noop);
    vi.spyOn(console, "warn").mockImplementation(noop);
    vi.spyOn(console, "error").mockImplementation(noop);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    setWriteMode("ask");
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("scaffolds an empty non-Git dir, creates baseline HEAD commit without unrelated files, and installs zero classic hooks", async () => {
    const dir = makeTempDir();
    writeFileRel(dir, "notes.txt", "unrelated user file\n");
    vi.spyOn(process, "cwd").mockReturnValue(dir);

    await init({ t3Discussion: true });

    const head = readGitHead(dir);
    expect(head).toMatch(/^[0-9a-f]{40}$/);

    const committed = git(dir, [
      "show",
      "--pretty=format:",
      "--name-only",
      "HEAD",
    ])
      .split(/\r?\n/)
      .filter(Boolean)
      .sort();
    expect(committed).toEqual(
      [
        ".agents/skills/mini-trellis-t3-spec-sync/SKILL.md",
        ".gitignore",
        ".trellis/.mini-trellis-manifest.json",
        "AGENTS.md",
        "docs/README.md",
        "docs/archive/.gitkeep",
        "docs/reports/.gitkeep",
        "docs/specs/.gitkeep",
      ].sort(),
    );
    expect(committed).not.toContain("notes.txt");

    const untracked = git(dir, ["ls-files", "--others", "--exclude-standard"]);
    expect(untracked).toBe("notes.txt");

    const agents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    const lineCount = agents.trimEnd().split(/\r?\n/).length;
    expect(lineCount).toBeGreaterThanOrEqual(30);
    expect(lineCount).toBeLessThanOrEqual(50);
    expect(agents).toContain(TRELLIS_BLOCK_START);
    expect(agents).toContain(TRELLIS_BLOCK_END);
    expect(agents).toContain("docs/specs/");
    expect(agents).toContain("docs/reports/");
    expect(agents).toContain("docs/archive/");
    expect(agents).toContain("mini-trellis-t3-spec-sync");
    expect(agents).toContain("mini-trellis mem check");

    expect(
      fs.readFileSync(path.join(dir, T3_SPEC_SYNC_SKILL_PATH), "utf8"),
    ).toBe(t3SpecSyncSkillContent);

    const manifest = readManifest(dir);
    expect(manifest.profile).toBe("t3-discussion");
    expect(manifest.files[T3_SPEC_SYNC_SKILL_PATH]).toBe(
      hashContent(t3SpecSyncSkillContent),
    );

    expect(fs.existsSync(path.join(dir, ".trellis/scripts"))).toBe(false);
    expect(fs.existsSync(path.join(dir, ".trellis/tasks"))).toBe(false);
    expect(fs.existsSync(path.join(dir, ".trellis/.runtime"))).toBe(false);
    expect(fs.existsSync(path.join(dir, ".trellis/workspace"))).toBe(false);
    expect(fs.existsSync(path.join(dir, ".agents/hooks.json"))).toBe(false);
    expect(fs.existsSync(path.join(dir, ".codex/hooks.json"))).toBe(false);
    expect(needsTrellisMigration(dir)).toBe(false);
  });

  it("commits an unborn Git repo cleanly with .gitignore, unset git identity, and preserves pre-staged user files", async () => {
    const dir = makeTempDir();
    const emptyGitConfig = path.join(makeTempDir("git-empty-"), "gitconfig");
    fs.writeFileSync(emptyGitConfig, "");
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
    vi.stubEnv("GIT_CONFIG_GLOBAL", emptyGitConfig);

    git(dir, ["init", "-q"]);
    writeFileRel(dir, "scratch.txt", "do not commit\n");
    writeFileRel(dir, "staged-secret.txt", "keep staged only\n");
    git(dir, ["add", "staged-secret.txt"]);
    vi.spyOn(process, "cwd").mockReturnValue(dir);

    await init({ t3Discussion: true });

    expect(readGitHead(dir)).toMatch(/^[0-9a-f]{40}$/);
    expect(fs.existsSync(path.join(dir, ".gitignore"))).toBe(true);
    const committed = git(dir, [
      "show",
      "--pretty=format:",
      "--name-only",
      "HEAD",
    ])
      .split(/\r?\n/)
      .filter(Boolean);
    expect(committed).toContain("AGENTS.md");
    expect(committed).toContain(".gitignore");
    expect(committed).not.toContain("scratch.txt");
    expect(committed).not.toContain("staged-secret.txt");

    // Pre-staged user file stays staged in index; scaffolded files match HEAD.
    const status = git(dir, ["status", "--porcelain"]);
    expect(status).toContain("A  staged-secret.txt");
    expect(status).toContain("?? scratch.txt");
    expect(status).not.toContain("AGENTS.md");
  });

  it("preserves existing Git HEAD without creating a commit when HEAD already exists", async () => {
    const dir = makeTempDir();
    git(dir, ["init", "-q"]);
    git(dir, ["config", "user.name", "Tester"]);
    git(dir, ["config", "user.email", "tester@example.com"]);
    writeFileRel(dir, "README.md", "# Existing Repo\n");
    git(dir, ["add", "README.md"]);
    git(dir, ["commit", "-q", "-m", "initial commit"]);
    const beforeSha = readGitHead(dir);

    vi.spyOn(process, "cwd").mockReturnValue(dir);
    await init({ t3Discussion: true });

    expect(readGitHead(dir)).toBe(beforeSha);
    expect(fs.existsSync(path.join(dir, ".gitignore"))).toBe(false);
    expect(readManifest(dir).profile).toBe("t3-discussion");
  });

  it("preserves existing AGENTS.md content and appends the managed block idempotently", async () => {
    const dir = makeTempDir();
    const userAgents = "# Custom Project\n\nKeep this exact rule.\n";
    writeFileRel(dir, "AGENTS.md", userAgents);
    vi.spyOn(process, "cwd").mockReturnValue(dir);

    await init({ t3Discussion: true });
    const afterFirst = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    expect(afterFirst).toContain("# Custom Project");
    expect(afterFirst).toContain("Keep this exact rule.");
    expect(afterFirst).toContain(t3DiscussionAgentsBlock.trim());
    const shaAfterFirst = readGitHead(dir);

    await init({ t3Discussion: true });
    const afterSecond = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    expect(afterSecond).toBe(afterFirst);
    expect(afterSecond.match(/<!-- TRELLIS:START -->/g)).toHaveLength(1);
    expect(readGitHead(dir)).toBe(shaAfterFirst);
  });

  it("rejects combining --t3-discussion with classic host flags", async () => {
    const dir = makeTempDir();
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    await expect(init({ t3Discussion: true, claude: true })).rejects.toThrow(
      /--t3-discussion.*--claude/,
    );
    expect(fs.existsSync(path.join(dir, MANIFEST_PATH))).toBe(false);
  });

  it("runs profile-aware doctor checks without requiring Python or classic hooks", async () => {
    const dir = makeTempDir();
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    await init({ t3Discussion: true });

    const healthy = buildDoctorReport(dir);
    expect(healthy.ok).toBe(true);
    expect(healthy.profile).toBe("t3-discussion");
    expect(healthy.platforms).toEqual([]);
    expect(healthy.checks.map((c) => c.name)).toEqual([
      "profile",
      "git-head",
      "agents-md",
      "docs-structure",
      "spec-sync-skill",
      "classic-hooks",
      "doc-hygiene",
    ]);
    expect(healthy.checks.every((c) => c.level === "ok")).toBe(true);

    // Stray classic hook triggers a warning on classic-hooks.
    writeFileRel(dir, ".codex/hooks.json", "{}\n");
    const withStray = buildDoctorReport(dir);
    expect(
      withStray.checks.find((c) => c.name === "classic-hooks")?.level,
    ).toBe("warn");

    // Missing AGENTS.md fails doctor.
    fs.unlinkSync(path.join(dir, "AGENTS.md"));
    const missingAgents = buildDoctorReport(dir);
    expect(missingAgents.ok).toBe(false);
    expect(
      missingAgents.checks.find((c) => c.name === "agents-md")?.level,
    ).toBe("error");
  });

  it("refreshes managed skill and AGENTS.md block without installing classic scripts or hooks", async () => {
    const dir = makeTempDir();
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    await init({ t3Discussion: true });

    // Simulate an older managed version of SKILL.md and an outdated managed AGENTS.md block.
    const oldSkill = "# Old managed skill\n";
    writeFileRel(dir, T3_SPEC_SYNC_SKILL_PATH, oldSkill);
    const manifest = readManifest(dir);
    manifest.files[T3_SPEC_SYNC_SKILL_PATH] = hashContent(oldSkill);
    writeManifest(dir, manifest);

    writeFileRel(
      dir,
      "AGENTS.md",
      "# My App\n\n<!-- TRELLIS:START -->\nold block\n\nManaged by mini-trellis (t3-discussion).\n<!-- TRELLIS:END -->\n\nCustom footer\n",
    );

    const dry = runRefresh({ cwd: dir, dryRun: true, json: true });
    expect(dry.ok).toBe(true);
    expect(dry.profile).toBe("t3-discussion");
    expect(dry.tasks).toBeUndefined();
    expect(
      dry.items.find((i) => i.path === T3_SPEC_SYNC_SKILL_PATH)?.action,
    ).toBe("update");
    expect(dry.items.find((i) => i.path === "AGENTS.md")?.action).toBe("merge");
    expect(
      fs.readFileSync(path.join(dir, T3_SPEC_SYNC_SKILL_PATH), "utf8"),
    ).toBe(oldSkill);

    const applied = runRefresh({ cwd: dir, json: true });
    expect(applied.ok).toBe(true);
    expect(
      fs.readFileSync(path.join(dir, T3_SPEC_SYNC_SKILL_PATH), "utf8"),
    ).toBe(t3SpecSyncSkillContent);
    const refreshedAgents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    expect(refreshedAgents).toContain("# My App");
    expect(refreshedAgents).toContain("Custom footer");
    expect(refreshedAgents).toContain(t3DiscussionAgentsBlock.trim());
    expect(fs.existsSync(path.join(dir, ".trellis/scripts"))).toBe(false);

    // Reject classic host flags on a t3-discussion project.
    const withHostFlag = buildRefreshPlan(dir, ["claude-code"]);
    expect(withHostFlag.ok).toBe(false);
    expect(withHostFlag.items[0]?.action).toBe("conflict");

    // Preserve user AGENTS.md without markers if the user removed the managed block.
    writeFileRel(dir, "AGENTS.md", "# Plain user agents\n");
    const withoutMarkers = runRefresh({ cwd: dir, json: true });
    expect(withoutMarkers.ok).toBe(true);
    expect(
      withoutMarkers.items.find((i) => i.path === "AGENTS.md")?.action,
    ).toBe("unchanged");
    expect(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8")).toBe(
      "# Plain user agents\n",
    );
  });

  it("reports concise t3-discussion status including doc counts and hygiene findings", async () => {
    const dir = makeTempDir();
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    await init({ t3Discussion: true });

    writeFileRel(dir, "docs/specs/core-v1.md", "# Core v1\n\nOld spec.\n");
    writeFileRel(dir, "docs/specs/core-v2.md", "# Core v2\n\nCurrent spec.\n");
    writeFileRel(
      dir,
      "docs/reports/stage1-report.md",
      "# Stage 1\n\n" + "line\n".repeat(420),
    );
    writeFileRel(
      dir,
      "docs/archive/old-report.md",
      "# Archived\n\n" + "line\n".repeat(500),
    );

    const report = t3DiscussionStatus(dir);
    expect(report.profile).toBe("t3-discussion");
    expect(report.gitHead.ready).toBe(true);
    expect(report.docs).toMatchObject({
      specs: 2,
      reports: 1,
      archived: 1,
    });
    expect(report.hygiene.deprecatedSpecs).toBe(1);
    expect(report.hygiene.oversizedDocs).toBe(1);

    const logs: string[] = [];
    vi.mocked(console.log).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    runStatus(false, dir);
    const text = logs.join("\n");
    expect(text).toContain("Profile: t3-discussion");
    expect(text).toContain("Git HEAD: ready");
    expect(text).toContain("1 archived");
    expect(text).not.toContain("Tasks:");
  });

  it("auto-enables hygiene in mem check for t3-discussion, supports --hygiene, and leaves classic mode unchanged", async () => {
    const t3Dir = makeTempDir("mini-trellis-t3-mem-");
    vi.spyOn(process, "cwd").mockReturnValue(t3Dir);
    await init({ t3Discussion: true });

    writeFileRel(t3Dir, "docs/specs/asset-spec-v1.md", "# Asset v1\n");
    writeFileRel(t3Dir, "docs/specs/asset-spec-v2.md", "# Asset v2\n");
    writeFileRel(
      t3Dir,
      "docs/reports/big-report.md",
      "# Big\n\n" + "x".repeat(25_000),
    );
    writeFileRel(
      t3Dir,
      "docs/archive/archived-big.md",
      "# Archived Big\n\n" + "x".repeat(25_000),
    );

    const logs: string[] = [];
    vi.mocked(console.log).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });

    // Auto-hygiene in t3-discussion profile without passing --hygiene.
    runMem(["check", "--cwd", t3Dir, "--json"]);
    const t3Report = JSON.parse(logs.join("\n")) as {
      issues: { kind: string; path: string }[];
    };
    expect(t3Report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "deprecated-spec",
          path: "docs/specs/asset-spec-v1.md",
        }),
        expect.objectContaining({
          kind: "oversized-doc",
          path: "docs/reports/big-report.md",
        }),
      ]),
    );
    expect(
      t3Report.issues.some((i) => i.path === "docs/archive/archived-big.md"),
    ).toBe(false);

    // Classic project: default mem check keeps hygiene off; --hygiene opts in.
    const classicDir = makeTempDir("mini-trellis-classic-mem-");
    git(classicDir, ["init", "-q"]);
    writeFileRel(classicDir, "docs/specs/asset-spec-v1.md", "# Asset v1\n");
    writeFileRel(classicDir, "docs/specs/asset-spec-v2.md", "# Asset v2\n");
    writeFileRel(
      classicDir,
      "docs/reports/big-report.md",
      "# Big\n\n" + "x".repeat(25_000),
    );

    logs.length = 0;
    runMem(["check", "--cwd", classicDir, "--json"]);
    const classicDefault = JSON.parse(logs.join("\n")) as {
      issues: { kind: string; path: string }[];
    };
    expect(classicDefault.issues).toEqual([]);

    logs.length = 0;
    runMem(["check", "--cwd", classicDir, "--hygiene", "--json"]);
    const classicHygiene = JSON.parse(logs.join("\n")) as {
      issues: { kind: string; path: string }[];
    };
    expect(classicHygiene.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "deprecated-spec",
          path: "docs/specs/asset-spec-v1.md",
        }),
        expect.objectContaining({
          kind: "oversized-doc",
          path: "docs/reports/big-report.md",
        }),
      ]),
    );

    logs.length = 0;
    runMem(["check", "--cwd", classicDir, "--t3-discussion", "--json"]);
    const classicAlias = JSON.parse(logs.join("\n")) as {
      issues: { kind: string; path: string }[];
    };
    expect(classicAlias.issues).toHaveLength(classicHygiene.issues.length);
  });

  it("uninstalls managed t3-discussion artifacts while preserving user docs and Git history", async () => {
    const dir = makeTempDir();
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    await init({ t3Discussion: true });

    writeFileRel(dir, "docs/specs/keep-me.md", "# Keep Me\n");
    const headBefore = readGitHead(dir);

    await uninstall({ dryRun: true });
    expect(fs.existsSync(path.join(dir, MANIFEST_PATH))).toBe(true);
    expect(fs.existsSync(path.join(dir, T3_SPEC_SYNC_SKILL_PATH))).toBe(true);

    await uninstall({ yes: true });

    expect(fs.existsSync(path.join(dir, ".trellis"))).toBe(false);
    expect(fs.existsSync(path.join(dir, T3_SPEC_SYNC_SKILL_PATH))).toBe(false);
    expect(fs.existsSync(path.join(dir, ".agents"))).toBe(false);

    const remainingAgents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    expect(remainingAgents).toContain("# <Project Name>");
    expect(remainingAgents).not.toContain(TRELLIS_BLOCK_START);
    expect(remainingAgents).not.toContain(TRELLIS_BLOCK_END);

    expect(
      fs.readFileSync(path.join(dir, "docs/specs/keep-me.md"), "utf8"),
    ).toBe("# Keep Me\n");
    expect(fs.existsSync(path.join(dir, "docs/README.md"))).toBe(true);
    expect(readGitHead(dir)).toBe(headBefore);
  });

  it("blocks doctor, refresh, init, and uninstall when AGENTS.md markers are damaged", async () => {
    const dir = makeTempDir();
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    await init({ t3Discussion: true });

    const broken =
      "# Project\n\n<!-- TRELLIS:START -->\nUnclosed user rules\n";
    writeFileRel(dir, "AGENTS.md", broken);

    const doctor = buildDoctorReport(dir);
    expect(doctor.ok).toBe(false);
    expect(doctor.profile).toBe("t3-discussion");
    expect(doctor.checks).toContainEqual({
      name: "instructions",
      level: "error",
      detail: expect.stringMatching(/AGENTS\.md.*marker/i),
    });

    const refreshed = runRefresh({ cwd: dir, json: true });
    expect(refreshed.ok).toBe(false);
    expect(refreshed.items).toContainEqual(
      expect.objectContaining({ path: "AGENTS.md", action: "conflict" }),
    );
    expect(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8")).toBe(broken);

    await expect(init({ t3Discussion: true })).rejects.toThrow(
      /AGENTS\.md.*marker/i,
    );
    await expect(uninstall({ dryRun: true })).rejects.toThrow(
      /AGENTS\.md.*marker/i,
    );
  });

  it("preserves skipped pre-existing SKILL.md and user-modified SKILL.md across uninstall", async () => {
    const skippedDir = makeTempDir("mini-trellis-t3-skip-");
    const customSkill = "# User custom spec sync skill\n";
    writeFileRel(skippedDir, T3_SPEC_SYNC_SKILL_PATH, customSkill);
    vi.spyOn(process, "cwd").mockReturnValue(skippedDir);

    await init({ t3Discussion: true, skipExisting: true });
    expect(readManifest(skippedDir).files[T3_SPEC_SYNC_SKILL_PATH]).toBeUndefined();
    const committed = git(skippedDir, [
      "show",
      "--pretty=format:",
      "--name-only",
      "HEAD",
    ]);
    expect(committed).not.toContain(T3_SPEC_SYNC_SKILL_PATH);

    await uninstall({ yes: true });
    expect(
      fs.readFileSync(path.join(skippedDir, T3_SPEC_SYNC_SKILL_PATH), "utf8"),
    ).toBe(customSkill);

    const editedDir = makeTempDir("mini-trellis-t3-edited-");
    vi.spyOn(process, "cwd").mockReturnValue(editedDir);
    await init({ t3Discussion: true });
    const editedSkill = `${t3SpecSyncSkillContent}\n## Local Addition\n`;
    writeFileRel(editedDir, T3_SPEC_SYNC_SKILL_PATH, editedSkill);

    await uninstall({ yes: true });
    expect(
      fs.readFileSync(path.join(editedDir, T3_SPEC_SYNC_SKILL_PATH), "utf8"),
    ).toBe(editedSkill);
  });

  it("fails closed on corrupt manifest and keeps repeat uninstall idempotent with unrelated user files", async () => {
    const dir = makeTempDir();
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    await init({ t3Discussion: true });
    writeFileRel(dir, ".trellis/other-data.bin", "keep-me");
    writeFileRel(dir, ".pi/settings.json", "{}\n");

    // Corrupt manifest + valid T3 AGENTS.md fails closed on uninstall, refresh, doctor.
    writeFileRel(dir, MANIFEST_PATH, "{broken");
    await expect(uninstall({ yes: true })).rejects.toThrow(/manifest/i);
    expect(fs.readFileSync(path.join(dir, ".trellis/other-data.bin"), "utf8")).toBe(
      "keep-me",
    );
    const badRefresh = runRefresh({ cwd: dir, json: true });
    expect(badRefresh.ok).toBe(false);
    expect(fs.existsSync(path.join(dir, ".trellis/scripts"))).toBe(false);
    expect(buildDoctorReport(dir).ok).toBe(false);

    // Restore valid manifest, run uninstall once, then repeat uninstall with stray user files.
    writeManifest(dir, {
      version: 1,
      profile: "t3-discussion",
      files: { [T3_SPEC_SYNC_SKILL_PATH]: hashContent(t3SpecSyncSkillContent) },
    });
    await uninstall({ yes: true });
    expect(fs.existsSync(path.join(dir, MANIFEST_PATH))).toBe(false);
    expect(fs.readFileSync(path.join(dir, ".trellis/other-data.bin"), "utf8")).toBe(
      "keep-me",
    );
    expect(fs.readFileSync(path.join(dir, ".pi/settings.json"), "utf8")).toBe(
      "{}\n",
    );

    // Second uninstall is a no-op and never wipes user .trellis/config.yaml, .trellis/other-data.bin, or .pi/settings.json.
    writeFileRel(dir, ".trellis/config.yaml", "custom: true\n");
    await uninstall({ yes: true });
    expect(fs.readFileSync(path.join(dir, ".trellis/config.yaml"), "utf8")).toBe(
      "custom: true\n",
    );
    expect(fs.readFileSync(path.join(dir, ".trellis/other-data.bin"), "utf8")).toBe(
      "keep-me",
    );
    expect(fs.readFileSync(path.join(dir, ".pi/settings.json"), "utf8")).toBe(
      "{}\n",
    );
  });

  it("never claims pre-existing same-byte SKILL.md during refresh, and fails closed on profile/AGENTS mismatch", async () => {
    const dir = makeTempDir("mini-trellis-same-byte-");
    writeFileRel(dir, T3_SPEC_SYNC_SKILL_PATH, t3SpecSyncSkillContent);
    vi.spyOn(process, "cwd").mockReturnValue(dir);

    await init({ t3Discussion: true });
    expect(readManifest(dir).files[T3_SPEC_SYNC_SKILL_PATH]).toBeUndefined();

    const refreshed = runRefresh({ cwd: dir, json: true });
    expect(refreshed.ok).toBe(true);
    expect(readManifest(dir).files[T3_SPEC_SYNC_SKILL_PATH]).toBeUndefined();

    await uninstall({ yes: true });
    expect(fs.readFileSync(path.join(dir, T3_SPEC_SYNC_SKILL_PATH), "utf8")).toBe(
      t3SpecSyncSkillContent,
    );

    // Classic manifest (missing profile) + T3 AGENTS.md block -> corrupt (fail closed).
    const conflictDir = makeTempDir("mini-trellis-conflict-");
    vi.spyOn(process, "cwd").mockReturnValue(conflictDir);
    await init({ t3Discussion: true });
    writeFileRel(
      conflictDir,
      MANIFEST_PATH,
      JSON.stringify({ version: 1, files: {} }),
    );
    await expect(uninstall({ yes: true })).rejects.toThrow(/t3-discussion/i);
    expect(runRefresh({ cwd: conflictDir, json: true }).ok).toBe(false);
    expect(buildDoctorReport(conflictDir).ok).toBe(false);

    // Missing manifest + valid T3 AGENTS.md -> still recognized as T3 across commands.
    fs.unlinkSync(path.join(conflictDir, MANIFEST_PATH));
    const docReport = buildDoctorReport(conflictDir);
    expect(docReport.profile).toBe("t3-discussion");
    expect(
      docReport.checks.find((c) => c.name === "profile")?.level,
    ).toBe("warn");
    await expect(init({ codex: true, yes: true })).rejects.toThrow(
      /t3-discussion.*uninstall/i,
    );
    await uninstall({ yes: true });
    // User's SKILL.md is untouched when manifest was missing; only managed AGENTS.md block stripped.
    expect(
      fs.existsSync(path.join(conflictDir, T3_SPEC_SYNC_SKILL_PATH)),
    ).toBe(true);
    expect(
      fs.readFileSync(path.join(conflictDir, "AGENTS.md"), "utf8"),
    ).not.toContain(TRELLIS_BLOCK_START);
  });

  it("keeps pre-staged AGENTS.md untouched, handles retry + ignoring .gitignore + corrupt .git/config", async () => {
    // 1. Pre-existing staged AGENTS.md vA + modified worktree vB in unborn repo.
    const dir = makeTempDir("mini-trellis-agents-idx-");
    git(dir, ["init", "-q"]);
    writeFileRel(dir, "AGENTS.md", "# Staged vA\n");
    git(dir, ["add", "AGENTS.md"]);
    writeFileRel(dir, "AGENTS.md", "# Worktree vB\n");
    // Also ignore .trellis/ and .agents/ in user's .gitignore to verify explicit -f staging.
    writeFileRel(dir, ".gitignore", ".trellis/\n.agents/\n");
    vi.spyOn(process, "cwd").mockReturnValue(dir);

    await init({ t3Discussion: true });
    const committed = git(dir, [
      "show",
      "--pretty=format:",
      "--name-only",
      "HEAD",
    ])
      .split(/\r?\n/)
      .filter(Boolean);
    expect(committed).not.toContain("AGENTS.md");
    expect(committed).toContain(MANIFEST_PATH);
    expect(committed).toContain(T3_SPEC_SYNC_SKILL_PATH);
    // Real index still holds staged vA; worktree holds vB + managed block.
    expect(git(dir, ["show", ":AGENTS.md"])).toBe("# Staged vA");
    const worktreeAgents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    expect(worktreeAgents).toContain("# Worktree vB");
    expect(worktreeAgents).toContain(TRELLIS_BLOCK_START);

    // 2. Retry after interrupted commit (unborn HEAD with files already on disk).
    const retryDir = makeTempDir("mini-trellis-retry-");
    git(retryDir, ["init", "-q"]);
    writeFileRel(retryDir, "AGENTS.md", fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8"));
    fs.unlinkSync(path.join(retryDir, "AGENTS.md"));
    vi.spyOn(process, "cwd").mockReturnValue(retryDir);
    await init({ t3Discussion: true });
    // Reset to unborn HEAD (keep all scaffolded files on disk) and re-run init.
    fs.rmSync(path.join(retryDir, ".git"), { recursive: true, force: true });
    git(retryDir, ["init", "-q"]);
    await init({ t3Discussion: true });
    const retried = git(retryDir, [
      "show",
      "--pretty=format:",
      "--name-only",
      "HEAD",
    ])
      .split(/\r?\n/)
      .filter(Boolean);
    expect(retried).toEqual(
      expect.arrayContaining([
        "AGENTS.md",
        "docs/README.md",
        ".gitignore",
        MANIFEST_PATH,
        T3_SPEC_SYNC_SKILL_PATH,
      ]),
    );

    // 3. Corrupt .git/config rethrows instead of silently returning null HEAD.
    const badGit = makeTempDir("mini-trellis-badgit-");
    git(badGit, ["init", "-q"]);
    fs.writeFileSync(path.join(badGit, ".git", "config"), "[broken\n");
    expect(() => readGitHead(badGit)).toThrow(/git rev-parse --verify HEAD failed/i);
  });

  it("works identically from subdirectories, avoids Python in mem docs/recall, blocks task commands, and keeps empty .pi/", async () => {
    const dir = makeTempDir("mini-trellis-subdir-");
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    await init({ t3Discussion: true });
    writeFileRel(dir, "docs/specs/v1-v1.md", "# Old\n");
    writeFileRel(dir, "docs/specs/v1-v2.md", "# New\n");
    writeFileRel(dir, "src/nested/file.ts", "export const x = 1;\n");
    fs.mkdirSync(path.join(dir, ".pi"), { recursive: true });

    const sub = path.join(dir, "src", "nested");
    expect(runRefresh({ cwd: sub, json: true }).profile).toBe("t3-discussion");

    const logs: string[] = [];
    vi.mocked(console.log).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    runStatus(true, sub);
    expect(JSON.parse(logs.join("\n")).profile).toBe("t3-discussion");

    logs.length = 0;
    runMem(["check", "--cwd", sub, "--json"]);
    expect(JSON.parse(logs.join("\n")).issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "deprecated-spec",
          path: "docs/specs/v1-v1.md",
        }),
      ]),
    );

    // Zero Python spawned in mem docs/recall even with host session env + broken Python cmd.
    vi.stubEnv("CODEX_THREAD_ID", "t3-thread-1");
    vi.stubEnv("TRELLIS_PYTHON_CMD", "nonexistent-python-binary-xyz");
    logs.length = 0;
    runMem(["docs", "New", "--cwd", sub, "--json"]);
    expect(JSON.parse(logs.join("\n")).hits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "docs/specs/v1-v2.md" }),
      ]),
    );

    // mini-trellis task commands are rejected cleanly in t3-discussion.
    expect(() =>
      createTask(
        {
          title: "Nope",
          goal: "Nope",
          scope: "src/",
          references: [],
          completion: ["done"],
          steps: ["step 1"],
          checks: ["check 1"],
        },
        sub,
      ),
    ).toThrow(/t3-discussion/i);
    expect(() => runTaskAction({ action: "list" }, sub)).toThrow(
      /t3-discussion/i,
    );
    expect(fs.existsSync(path.join(dir, ".trellis/tasks"))).toBe(false);

    // Unrelated empty .pi/ survives T3 uninstall.
    vi.spyOn(process, "cwd").mockReturnValue(sub);
    await uninstall({ yes: true });
    expect(fs.existsSync(path.join(dir, ".pi"))).toBe(true);
    expect(fs.existsSync(path.join(dir, ".trellis"))).toBe(false);
    expect(fs.existsSync(path.join(dir, ".agents"))).toBe(false);
  });

  it("ignores unrelated .pi/settings.json during zero-arg T3 refresh", async () => {
    const dir = makeTempDir();
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    await init({ t3Discussion: true });
    writeFileRel(dir, ".pi/settings.json", "{}\n");

    const refreshed = runRefresh({ cwd: dir, json: true });
    expect(refreshed.ok).toBe(true);
    expect(refreshed.profile).toBe("t3-discussion");
    expect(refreshed.platforms).toEqual([]);
    expect(fs.readFileSync(path.join(dir, ".pi/settings.json"), "utf8")).toBe(
      "{}\n",
    );
  });

  it("blocks bidirectional cross-mode mixing between classic and t3-discussion init", async () => {
    const t3Dir = makeTempDir("mini-trellis-mix-t3-");
    vi.spyOn(process, "cwd").mockReturnValue(t3Dir);
    await init({ t3Discussion: true });

    await expect(
      init({ force: true, codex: true, yes: true }),
    ).rejects.toThrow(/t3-discussion.*uninstall/i);
    expect(fs.existsSync(path.join(t3Dir, ".trellis/scripts"))).toBe(false);
    expect(fs.existsSync(path.join(t3Dir, ".codex"))).toBe(false);

    const classicDir = makeTempDir("mini-trellis-mix-classic-");
    writeFileRel(classicDir, ".trellis/scripts/add_session.py", "# hook\n");
    writeManifest(classicDir, { version: 1, files: {} });
    vi.spyOn(process, "cwd").mockReturnValue(classicDir);

    await expect(init({ t3Discussion: true })).rejects.toThrow(
      /classic.*uninstall/i,
    );
    expect(readManifest(classicDir).profile).toBeUndefined();
    expect(fs.existsSync(path.join(classicDir, T3_SPEC_SYNC_SKILL_PATH))).toBe(
      false,
    );
  });

  it("isolates T3 from migrate and flags Pi/OMP extensions, workflow.md, and journals in doctor", async () => {
    const dir = makeTempDir();
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    await init({ t3Discussion: true });
    const agentsBefore = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");

    writeFileRel(dir, ".trellis/workflow.md", "# Legacy\n");
    writeFileRel(dir, ".pi/extensions/mini-trellis/index.ts", "export {};\n");
    writeFileRel(dir, ".omp/extensions/mini-trellis/index.ts", "export {};\n");
    writeFileRel(dir, ".trellis/workspace/alice/journal-1.md", "# Journal\n");
    writeFileRel(
      dir,
      ".trellis/workspace/alice/journal-stage-1.md",
      "# Stage Journal\n",
    );

    expect(needsTrellisMigration(dir)).toBe(false);
    await migrate({ yes: true });
    expect(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8")).toBe(
      agentsBefore,
    );
    expect(fs.existsSync(path.join(dir, ".trellis/scripts"))).toBe(false);

    const report = buildDoctorReport(dir);
    expect(report.profile).toBe("t3-discussion");
    const classicCheck = report.checks.find((c) => c.name === "classic-hooks");
    expect(classicCheck?.level).toBe("warn");
    expect(classicCheck?.detail).toContain(".trellis/workflow.md");
    expect(classicCheck?.detail).toContain(".pi/extensions/mini-trellis");
    expect(classicCheck?.detail).toContain(".omp/extensions/mini-trellis");
    expect(classicCheck?.detail).toContain(
      ".trellis/workspace/alice/journal-1.md",
    );
    expect(classicCheck?.detail).toContain(
      ".trellis/workspace/alice/journal-stage-1.md",
    );
  });

  it("refuses T3 uninstall when manifest path escapes project root via symlink", async () => {
    const dir = makeTempDir("mini-trellis-manifest-link-");
    const outside = makeTempDir("mini-trellis-outside-");
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    await init({ t3Discussion: true });

    const externalManifest = path.join(outside, "external-manifest.json");
    fs.copyFileSync(path.join(dir, MANIFEST_PATH), externalManifest);
    fs.unlinkSync(path.join(dir, MANIFEST_PATH));
    try {
      fs.symlinkSync(externalManifest, path.join(dir, MANIFEST_PATH), "file");
    } catch (error) {
      if (
        process.platform === "win32" &&
        (error as NodeJS.ErrnoException).code === "EPERM"
      ) {
        return;
      }
      throw error;
    }

    await expect(uninstall({ yes: true })).rejects.toThrow(/escapes project root/i);
    expect(fs.existsSync(externalManifest)).toBe(true);
  });

  it("P0-A: preserves .trellis/ user data on repeat uninstall with stray add_session.py and blocks legacy uninstall", async () => {
    // 1. T3 + stray old add_session.py + user .trellis/other-data.bin uninstalled twice.
    const dir = makeTempDir("mini-trellis-p0a-repeat-");
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    await init({ t3Discussion: true });
    writeFileRel(dir, ".trellis/scripts/add_session.py", "# old script\n");
    writeFileRel(dir, ".trellis/other-data.bin", "important-user-data");

    await uninstall({ yes: true });
    await uninstall({ yes: true });
    expect(
      fs.readFileSync(path.join(dir, ".trellis/other-data.bin"), "utf8"),
    ).toBe("important-user-data");
    expect(
      fs.readFileSync(path.join(dir, ".trellis/scripts/add_session.py"), "utf8"),
    ).toBe("# old script\n");

    // 2. Legacy Trellis block + add_session.py + other-data.bin -> uninstall refuses cleanly.
    const legacyDir = makeTempDir("mini-trellis-p0a-legacy-");
    writeFileRel(
      legacyDir,
      "AGENTS.md",
      "<!-- TRELLIS:START -->\n# Legacy Trellis\n<!-- TRELLIS:END -->\n",
    );
    writeFileRel(legacyDir, ".trellis/scripts/add_session.py", "# legacy\n");
    writeFileRel(legacyDir, ".trellis/other-data.bin", "legacy-user-data");
    vi.spyOn(process, "cwd").mockReturnValue(legacyDir);

    await expect(uninstall({ yes: true })).rejects.toThrow(/legacy|migrate/i);
    expect(
      fs.readFileSync(path.join(legacyDir, ".trellis/other-data.bin"), "utf8"),
    ).toBe("legacy-user-data");
    expect(
      fs.readFileSync(
        path.join(legacyDir, ".trellis/scripts/add_session.py"),
        "utf8",
      ),
    ).toBe("# legacy\n");
  });

  it("P0-B & P1: restricts unborn Git baseline to fixed allowlist, protects pre-staged starter AGENTS.md, edited SKILL.md, and corrupt .git", async () => {
    // 1. Malicious manifest keys "." and ".env" must NEVER stage user secrets.
    const maliciousDir = makeTempDir("mini-trellis-p0b-manifest-");
    git(maliciousDir, ["init", "-q"]);
    writeFileRel(maliciousDir, ".env", "SECRET=do-not-commit\n");
    writeManifest(maliciousDir, {
      version: 1,
      profile: "t3-discussion",
      files: { ".": "stale", ".env": "x" },
    });
    vi.spyOn(process, "cwd").mockReturnValue(maliciousDir);

    await init({ t3Discussion: true });
    const maliciousCommitted = git(maliciousDir, [
      "show",
      "--pretty=format:",
      "--name-only",
      "HEAD",
    ])
      .split(/\r?\n/)
      .filter(Boolean);
    expect(maliciousCommitted).not.toContain(".env");

    // 2. Pre-staged AGENTS.md vA with worktree matching exact t3DiscussionAgentsStarter.
    const stagedStarterDir = makeTempDir("mini-trellis-staged-starter-");
    git(stagedStarterDir, ["init", "-q"]);
    writeFileRel(stagedStarterDir, "AGENTS.md", "# Staged vA\n");
    git(stagedStarterDir, ["add", "AGENTS.md"]);
    writeFileRel(stagedStarterDir, "AGENTS.md", t3DiscussionAgentsStarter);
    vi.spyOn(process, "cwd").mockReturnValue(stagedStarterDir);

    await init({ t3Discussion: true });
    const stagedCommitted = git(stagedStarterDir, [
      "show",
      "--pretty=format:",
      "--name-only",
      "HEAD",
    ])
      .split(/\r?\n/)
      .filter(Boolean);
    expect(stagedCommitted).not.toContain("AGENTS.md");
    expect(git(stagedStarterDir, ["show", ":AGENTS.md"])).toBe("# Staged vA");

    // 3. Retry after failed commit with user-edited SKILL.md must NOT commit edited SKILL.md.
    const editedRetryDir = makeTempDir("mini-trellis-edited-retry-");
    git(editedRetryDir, ["init", "-q"]);
    vi.spyOn(process, "cwd").mockReturnValue(editedRetryDir);
    await init({ t3Discussion: true });
    fs.rmSync(path.join(editedRetryDir, ".git"), { recursive: true, force: true });
    git(editedRetryDir, ["init", "-q"]);
    const userSkill = `${t3SpecSyncSkillContent}\n## User custom edit\n`;
    writeFileRel(editedRetryDir, T3_SPEC_SYNC_SKILL_PATH, userSkill);

    await init({ t3Discussion: true });
    const retryCommitted = git(editedRetryDir, [
      "show",
      "--pretty=format:",
      "--name-only",
      "HEAD",
    ])
      .split(/\r?\n/)
      .filter(Boolean);
    expect(retryCommitted).not.toContain(T3_SPEC_SYNC_SKILL_PATH);
    expect(
      fs.readFileSync(path.join(editedRetryDir, T3_SPEC_SYNC_SKILL_PATH), "utf8"),
    ).toBe(userSkill);

    // 4. Corrupt .git file throws loudly instead of acting like a non-Git directory.
    const corruptGitFileDir = makeTempDir("mini-trellis-corrupt-gitfile-");
    writeFileRel(corruptGitFileDir, ".git", "gitdir: /nonexistent/invalid\n");
    vi.spyOn(process, "cwd").mockReturnValue(corruptGitFileDir);
    expect(() => readGitHead(corruptGitFileDir)).toThrow(
      /git rev-parse --verify HEAD failed/i,
    );
    await expect(init({ t3Discussion: true })).rejects.toThrow(/git/i);
  });

  it("P1: rejects invalid manifest hashes, nested subdir init, legacy refresh with .pi/settings.json, and enforces uninstall safety/order", async () => {
    // 1. Non-string / empty hash in manifest.files -> corrupt across commands.
    const badHashDir = makeTempDir("mini-trellis-bad-hash-");
    vi.spyOn(process, "cwd").mockReturnValue(badHashDir);
    await init({ t3Discussion: true });
    writeFileRel(
      badHashDir,
      MANIFEST_PATH,
      JSON.stringify({
        version: 1,
        profile: "t3-discussion",
        files: { [T3_SPEC_SYNC_SKILL_PATH]: null },
      }),
    );
    expect(inspectManifest(badHashDir).status).toBe("corrupt");
    await expect(uninstall({ yes: true })).rejects.toThrow(/invalid file hash/i);
    expect(runRefresh({ cwd: badHashDir, json: true }).ok).toBe(false);
    expect(buildDoctorReport(badHashDir).ok).toBe(false);

    // 2. Nested subdir init is rejected and points to parent root.
    const parentDir = makeTempDir("mini-trellis-nested-parent-");
    vi.spyOn(process, "cwd").mockReturnValue(parentDir);
    await init({ t3Discussion: true });
    const subDir = path.join(parentDir, "packages", "sub");
    fs.mkdirSync(subDir, { recursive: true });
    vi.spyOn(process, "cwd").mockReturnValue(subDir);
    await expect(init({ t3Discussion: true })).rejects.toThrow(
      /inside an existing mini-trellis project/i,
    );

    // 3. Legacy refresh with isolated .pi/settings.json blocks and does not select Pi
    //    (both legacy AGENTS.md block and residual .trellis/workflow.md without manifest/AGENTS).
    const legacyRefreshDir = makeTempDir("mini-trellis-legacy-refresh-");
    writeFileRel(
      legacyRefreshDir,
      "AGENTS.md",
      "<!-- TRELLIS:START -->\n# Legacy Trellis\n<!-- TRELLIS:END -->\n",
    );
    writeFileRel(legacyRefreshDir, ".pi/settings.json", "{}\n");
    const legacyRefresh = runRefresh({ cwd: legacyRefreshDir, json: true });
    expect(legacyRefresh.ok).toBe(false);
    expect(legacyRefresh.platforms).toEqual([]);
    expect(legacyRefresh.items[0]?.detail).toMatch(/migrate/i);

    const residueRefreshDir = makeTempDir("mini-trellis-residue-refresh-");
    writeFileRel(residueRefreshDir, ".trellis/workflow.md", "# Legacy workflow\n");
    writeFileRel(residueRefreshDir, ".pi/settings.json", "{}\n");
    const residueRefresh = runRefresh({ cwd: residueRefreshDir, json: true });
    expect(residueRefresh.ok).toBe(false);
    expect(residueRefresh.platforms).toEqual([]);
    expect(residueRefresh.items[0]?.detail).toMatch(/migrate/i);

    // 4. Unowned empty .agents/skills is preserved when T3 uninstall removes no skill.
    const unownedAgentsDir = makeTempDir("mini-trellis-unowned-agents-");
    fs.mkdirSync(path.join(unownedAgentsDir, ".agents/skills"), {
      recursive: true,
    });
    vi.spyOn(process, "cwd").mockReturnValue(unownedAgentsDir);
    await init({ t3Discussion: true });
    // Remove skill from manifest ownership and remove skill file so .agents/skills is empty & unowned.
    fs.rmSync(
      path.join(unownedAgentsDir, ".agents/skills/mini-trellis-t3-spec-sync"),
      { recursive: true, force: true },
    );
    writeManifest(unownedAgentsDir, {
      version: 1,
      profile: "t3-discussion",
      files: {},
    });
    await uninstall({ yes: true });
    expect(fs.existsSync(path.join(unownedAgentsDir, ".agents/skills"))).toBe(
      true,
    );

    // 5. P2-5: Failed skill unlink throws and leaves manifest on disk (manifest deleted LAST).
    const failOrderDir = makeTempDir("mini-trellis-fail-order-");
    vi.spyOn(process, "cwd").mockReturnValue(failOrderDir);
    await init({ t3Discussion: true });
    const skillAbs = path.join(failOrderDir, ...T3_SPEC_SYNC_SKILL_PATH.split("/"));
    const realUnlink = fs.unlinkSync;
    const unlinkSpy = vi
      .spyOn(fs, "unlinkSync")
      .mockImplementation((target: fs.PathLike) => {
        if (path.resolve(String(target)) === path.resolve(skillAbs)) {
          throw Object.assign(new Error("EACCES: permission denied"), {
            code: "EACCES",
          });
        }
        return realUnlink(target);
      });
    try {
      await expect(uninstall({ yes: true })).rejects.toThrow(
        /Failed to remove managed file.*SKILL\.md/i,
      );
    } finally {
      unlinkSpy.mockRestore();
    }
    expect(fs.existsSync(path.join(failOrderDir, MANIFEST_PATH))).toBe(true);
    expect(fs.existsSync(skillAbs)).toBe(true);

    // 6. External symlink/junction `.agents` is never traversed or deleted by empty-dir cleanup.
    const linkDir = makeTempDir("mini-trellis-agents-link-");
    const externalEmpty = makeTempDir("mini-trellis-ext-empty-");
    try {
      fs.symlinkSync(
        externalEmpty,
        path.join(linkDir, ".agents"),
        process.platform === "win32" ? "junction" : "dir",
      );
      executeManagedRemovalPlan(linkDir, {
        deletions: [],
        modifications: [],
        removeTrellisDir: false,
        managedEmptyDirs: [".agents/skills", ".agents"],
        allPosixPaths: [],
      });
      expect(fs.existsSync(externalEmpty)).toBe(true);
      expect(fs.lstatSync(path.join(linkDir, ".agents")).isSymbolicLink()).toBe(
        true,
      );
    } catch (error) {
      if (
        !(
          process.platform === "win32" &&
          (error as NodeJS.ErrnoException).code === "EPERM"
        )
      ) {
        throw error;
      }
    }
  });
});
