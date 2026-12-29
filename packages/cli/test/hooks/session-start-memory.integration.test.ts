/**
 * SessionStart contract: short entry point, with research recalled on demand.
 */

import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ModuleKind, transpileModule } from "typescript";

import { buildSessionContext } from "../../src/templates/opencode/lib/session-utils.js";
import { runTaskAction, parseTask, renderTask, taskStartupContext, type TaskRecord } from "../../src/commands/task.js";
import { buildDoctorReport } from "../../src/commands/doctor.js";

const CLI_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const TEMPLATE_SCRIPTS = path.join(CLI_ROOT, "src/templates/trellis/scripts");
const SHARED_HOOK = path.join(
  CLI_ROOT,
  "src/templates/shared-hooks/session-start.py",
);
const PYTHON_CMD = process.platform === "win32" ? "python" : "python3";

function hasPython(): boolean {
  try {
    execFileSync(PYTHON_CMD, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function stampMemorySkeleton(tmp: string): void {
  const scriptsDest = path.join(tmp, ".trellis", "scripts");
  fs.mkdirSync(scriptsDest, { recursive: true });
  fs.cpSync(TEMPLATE_SCRIPTS, scriptsDest, { recursive: true });

  fs.writeFileSync(
    path.join(tmp, ".trellis", "config.yaml"),
    'session_commit_message: "[mini-trellis] journal"\n',
  );

  const guides = path.join(tmp, ".trellis", "spec", "guides");
  fs.mkdirSync(guides, { recursive: true });
  fs.writeFileSync(path.join(guides, "index.md"), "# Guides\n");
  fs.writeFileSync(path.join(guides, "mini-memory.md"), "# Mini\n");

  const research = path.join(tmp, ".trellis", "research");
  fs.mkdirSync(path.join(research, "archive"), { recursive: true });
  fs.writeFileSync(path.join(research, "README.md"), "# Research\n");
  fs.writeFileSync(path.join(research, "hot-topic.md"), "# Hot\n");
  fs.writeFileSync(path.join(research, "archive", "cold-topic.md"), "# Cold\n");
  // What `mini-trellis migrate` leaves behind: a task directory that became a
  // topic, evidence files and all.
  fs.mkdirSync(path.join(research, CONVERGED_TOPIC, "research"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(research, CONVERGED_TOPIC, "research", "note.md"),
    "# Note\n",
  );
  fs.writeFileSync(
    path.join(research, CONVERGED_TOPIC, "research", "raw.csv"),
    "a,b\n",
  );
}

function writeCurrentTask(tmp: string, id = "task-one"): void {
  const tasks = path.join(tmp, ".trellis", "tasks");
  fs.mkdirSync(tasks, { recursive: true });
  const state: TaskRecord = {
    history: "Full old task history must not enter startup context.",
    version: 1,
    id,
    title: "Current task",
    status: "active",
    permission: "inspect_only",
    goal: "Verify the current contract.",
    scope: "src/",
    references: ["docs/contract.md"],
    completion: ["all tests pass"],
    steps: [
      {
        title: "Check the contract",
        status: "in_progress",
        result: "",
        check: "Compare the cited section",
      },
      {
        title: "Continue later",
        status: "pending",
        result: "",
        check: "Run relevant tests",
      },
    ],
    createdAt: "2026-11-20T00:00:00.000Z",
    updatedAt: "2026-11-20T00:00:00.000Z",
  };
  fs.writeFileSync(path.join(tasks, `${id}.md`), renderTask(state));
  vi.stubEnv("MINI_TRELLIS_TASK_FILE", path.join(tasks, id + ".md"));
}

function bind(tmp: string, host: string, session: string, id = "task-one") {
  const key = host === "codex" ? "CODEX_THREAD_ID" : "CLAUDE_CODE_SESSION_ID";
  vi.stubEnv(key, session);
  try {
    runTaskAction({ action: "select", id }, tmp);
  } finally {
    vi.stubEnv(key, undefined);
  }
}

/** A migrated task directory: one topic, not one note per file inside it. */
const CONVERGED_TOPIC = "09-11-pipeline-outage-meter-flow-impact";

function assertMemoryPayload(text: string): void {
  expect(text).toContain("mini-trellis mem docs");
  expect(text).toContain("mini-trellis mem read");
  expect(text).toContain("mini-trellis mem docs <query>");
  expect(text).not.toContain(".trellis/research/hot-topic.md");
  expect(text).not.toContain(`.trellis/research/${CONVERGED_TOPIC}/`);
  expect(text).not.toContain("<first-reply-notice>");
  expect(text).not.toContain("Research notes:");
  expect(text).not.toContain("workflow.md");
  expect(text).not.toContain("task.py");
  expect(text).not.toContain("finish-work");
  expect(text).not.toContain("trellis-brainstorm");
  expect(text).toMatch(/mini-trellis mem/);
}

describe.skipIf(!hasPython())("session-start memory contract", () => {
  let tmpDir: string;

  function hook(
    host = "claude",
    sessionId?: string,
    source = "startup",
    projectEnv?: Record<string, string>,
    includeCursorVersion = true,
  ) {
    const file = path.join(tmpDir, `.${host}/hooks/session-start.py`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(SHARED_HOOK, file);
    fs.writeFileSync(
      path.join(
        tmpDir,
        `.${host}/${host === "codex" ? "hooks" : host === "zcode" ? "config" : "settings"}.json`,
      ),
      "{}",
    );
    if (host === "zcode") {
      for (const name of ["remember", "session-insight", "update-spec"]) {
        const skill = path.join(tmpDir, `.agents/skills/mini-trellis-${name}/SKILL.md`);
        fs.mkdirSync(path.dirname(skill), { recursive: true });
        fs.writeFileSync(skill, `# ${name}\n`);
      }
    }
    if (host === "codebuddy") {
      const command = path.join(
        tmpDir,
        ".codebuddy/commands/mini-trellis/remember.md",
      );
      fs.mkdirSync(path.dirname(command), { recursive: true });
      fs.writeFileSync(command, "# Remember\n");
      const skill = path.join(tmpDir, ".codebuddy/skills/mini-trellis-remember/SKILL.md");
      fs.mkdirSync(path.dirname(skill), { recursive: true });
      fs.writeFileSync(skill, "# Remember\n");
    }
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !key.endsWith("_PROJECT_DIR") &&
          !key.endsWith("_NON_INTERACTIVE") &&
          !key.startsWith("TRELLIS_") &&
          key !== "CLAUDE_CODE_SESSION_ID" &&
          key !== "CLAUDE_ENV_FILE",
      ),
    );
    const result = spawnSync(PYTHON_CMD, [file], {
      cwd: tmpDir,
      encoding: "utf8",
      env: { ...env, ...projectEnv },
      input: JSON.stringify({
        cwd: tmpDir,
        source,
        session_id: sessionId,
        ...(host === "cursor" && includeCursorVersion
          ? { cursor_version: "3.28.7" }
          : {}),
      }),
    });
    expect(result.status, result.stderr).toBe(0);
    const data = JSON.parse(result.stdout);
    return {
      ...result,
      data,
      text: data.hookSpecificOutput?.additionalContext ?? "",
    };
  }

  beforeEach(() => {
    tmpDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "mini-trellis-ss-")),
    );
    stampMemorySkeleton(tmpDir);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it.each(["claude", "codex", "codebuddy", "zcode"])(
    "%s deduplicates startup and restores context after compact, clear and resume",
    (host) => {
      const first = hook(host, "same");
      assertMemoryPayload(first.text);
      const remember =
        host === "codex" || host === "zcode" ? "$mini-trellis-remember" : host === "codebuddy" ? "mini-trellis-remember" : "/mini-trellis:remember";
      const other =
        host === "codex" || host === "zcode" ? "/mini-trellis:remember" : "$mini-trellis-remember";
      expect(first.text).toContain(remember);
      expect(first.text).not.toContain(other);
      expect(hook(host, "same").data).toEqual({});
      const platform = host === "claude" ? "claude-code" : host;
      const runtime = buildDoctorReport(tmpDir).checks.find(
        (c) => c.name === `${platform}-runtime`,
      );
      expect(runtime?.level).toBe("ok");
      expect(runtime?.detail).toContain("deduped");
      expect(runtime?.detail).toContain("0 chars");
      expect(runtime?.detail).toContain(`Last injection: ${first.text.length} chars`);
      expect(hook(host, "new").text).toBe(first.text);
      for (const source of ["compact", "clear", "resume"]) {
        const text = hook(host, "same", source).text;
        assertMemoryPayload(text);
        expect(text).toContain(remember);
        expect(text).not.toContain(other);
        if (source === "compact") expect(text).toContain("follows compact");
        else expect(text).not.toContain("follows compact");
        if (host === "zcode") {
          expect(text).not.toContain("local session history");
          expect(text).not.toContain("mini-trellis mem context");
          expect(text).not.toContain("same");
        }
      }
      expect(first.text).not.toContain("follows compact");
      expect(first.text).not.toContain("read back");
      expect(first.text.length).toBeLessThan(1600);
    },
  );

  it("compact SessionStart reuses the summary without requesting whole-session replay", () => {
    for (const host of ["claude", "codex"] as const) {
      const sessionId = "compact-session-abc123";
      const remember =
        host === "codex" ? "$mini-trellis-remember" : "/mini-trellis:remember";
      const other =
        host === "codex" ? "/mini-trellis:remember" : "$mini-trellis-remember";
      const text = hook(host, sessionId, "compact").text;
      assertMemoryPayload(text);
      expect(text).toContain("follows compact");
      expect(text).not.toContain(`local session ${sessionId}`);
      expect(text).not.toContain(`mini-trellis mem context ${sessionId}`);
      expect(text).toContain(
        "Compaction does not reload skills, task history, journal, spec, research, or conversation history",
      );
      expect(text).toContain(
        "Do not run `mem recall`, `mem search`, or `mem read`",
      );
      expect(text).not.toContain("Orient from journal, spec, and research");
      const resumed = hook(host, sessionId, "resume");
      expect(resumed.text).not.toContain(`mem context ${sessionId}`);
      const afterResume = hook(host, sessionId, "compact");
      expect(afterResume.text).toContain("Reuse the summary and current task");
      expect(afterResume.text).not.toContain(`mini-trellis mem context ${sessionId}`);
      expect(text).toContain(remember);
      expect(text).not.toContain(other);
      expect(text).not.toMatch(/local session history:/);
      const again = hook(host, sessionId, "compact");
      expect(again.text).toBe(text);
      expect(again.text.length).toBeGreaterThan(0);
      expect(again.data).not.toEqual({});
    }
  });

  it("compact SessionStart stays generic when the host sends no session id", () => {
    const text = hook("claude", undefined, "compact").text;
    assertMemoryPayload(text);
    expect(text).toContain("follows compact");
    expect(text).toContain("Only if a specific fact is missing");
    expect(text).toContain("Compaction does not reload skills");
    expect(text).not.toContain("Orient from journal, spec, and research");
    expect(text).toContain("mini-trellis mem docs <query>");
    expect(text).toContain("mini-trellis mem read <ref>");
    expect(text).toContain("/mini-trellis:remember");
    expect(text).not.toMatch(/local session (?!history\b)\S+/);
    expect(text).not.toMatch(/mini-trellis mem context \S+/);

    const blank = hook("claude", "   ", "compact").text;
    expect(blank).toContain("Only if a specific fact is missing");
    expect(blank).not.toMatch(/mini-trellis mem context \S+/);
  });

  it.each(["sessionId", "sessionID"])(
    "compact SessionStart accepts the host field %s",
    (key) => {
      const file = path.join(tmpDir, ".claude/hooks/session-start.py");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.copyFileSync(SHARED_HOOK, file);
      const sessionId = "field-session-xyz";
      const result = spawnSync(PYTHON_CMD, [file], {
        cwd: tmpDir,
        encoding: "utf8",
        input: JSON.stringify({
          cwd: tmpDir,
          source: "compact",
          [key]: sessionId,
        }),
      });
      expect(result.status, result.stderr).toBe(0);
      const text =
        JSON.parse(result.stdout).hookSpecificOutput?.additionalContext ?? "";
      expect(text).not.toContain(`mini-trellis mem context ${sessionId}`);
      expect(text).toContain("Reuse the summary and current task");
    },
  );

  it("delivers changed entry content and fails open without identity or valid state", () => {
    const first = hook("claude", "same").text;
    fs.writeFileSync(
      path.join(tmpDir, ".trellis/.developer"),
      "name=changed-developer\n",
    );
    const changed = hook("claude", "same").text;
    expect(changed).not.toBe(first);
    expect(changed).toContain("changed-developer");
    fs.unlinkSync(path.join(tmpDir, ".trellis/.developer"));
    expect(hook("claude", "same").text).toBe(first);
    const dir = path.join(tmpDir, ".trellis/.runtime/context/claude");
    for (const file of fs.readdirSync(dir))
      fs.writeFileSync(path.join(dir, file), "{");
    expect(hook("claude", "same").text).toBe(first);
    expect(hook().text).toBe(first);
    expect(hook().text).toBe(first);
  });

  it("delivers context even when runtime metadata cannot be written", () => {
    fs.writeFileSync(path.join(tmpDir, ".trellis/.runtime"), "blocked");
    const result = hook("codex", "unwritable");
    assertMemoryPayload(result.text);
    expect(result.stderr).toContain("diagnostic write failed");
    expect(
      buildDoctorReport(tmpDir).checks.find((c) => c.name === "codex-runtime")
        ?.level,
    ).toBe("unknown");
  });

  it("keeps startup output constant for 0, 100 and 1000 research topics", () => {
    const dir = path.join(tmpDir, ".trellis/research");
    fs.rmSync(dir, { recursive: true });
    fs.mkdirSync(dir);
    const lengths: number[] = [];
    for (const count of [0, 100, 1000]) {
      for (let i = 0; i < count; i++)
        fs.writeFileSync(
          path.join(dir, `topic-${i}.md`),
          "# Private topic body\n",
        );
      const text = hook("claude", `topics-${count}`).text;
      lengths.push(text.length);
      expect(text).not.toContain("Private topic body");
      expect(text.length).toBeLessThan(1600);
    }
    expect(new Set(lengths).size).toBe(1);
  });

  it("python hook emits a bounded on-demand entry", () => {
    const hookDest = path.join(tmpDir, ".claude", "hooks");
    fs.mkdirSync(hookDest, { recursive: true });
    const hookPath = path.join(hookDest, "session-start.py");
    fs.copyFileSync(SHARED_HOOK, hookPath);

    const result = spawnSync(PYTHON_CMD, [hookPath], {
      cwd: tmpDir,
      encoding: "utf-8",
      input: JSON.stringify({ cwd: tmpDir, source: "startup" }),
      env: {
        ...process.env,
        CLAUDE_PROJECT_DIR: tmpDir,
      },
    });
    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout) as {
      hookSpecificOutput?: { additionalContext?: string };
      additional_context?: string;
    };
    const text =
      parsed.hookSpecificOutput?.additionalContext ??
      parsed.additional_context ??
      "";
    expect(text.length).toBeGreaterThan(0);
    assertMemoryPayload(text);
  });

  it.each(["ZCODE_PROJECT_DIR", "CODEX_PROJECT_DIR", "CLAUDE_PROJECT_DIR"])(
    "keeps Cursor's project state when %s is inherited",
    (outerProjectEnv) => {
      const other = path.join(tmpDir, "other");
      stampMemorySkeleton(other);
      fs.writeFileSync(path.join(other, ".trellis/.developer"), "name=other-project\n");
      fs.writeFileSync(path.join(tmpDir, ".trellis/.developer"), "name=cursor-project\n");
      const { text } = hook("cursor", "cursor-workspace", "startup", {
        CURSOR_PROJECT_DIR: tmpDir,
        [outerProjectEnv]: other,
      });
      expect(text).toContain("Developer: cursor-project");
      expect(
        JSON.parse(fs.readFileSync(path.join(tmpDir, ".trellis/.runtime/hooks/cursor.json"), "utf8")),
      ).toMatchObject({ platform: "cursor", last_status: "ok" });
      expect(fs.existsSync(path.join(other, ".trellis/.runtime"))).toBe(false);
    },
  );

  it.each([true, false])(
    "uses Cursor's payload cwd without its project variable (cursor_version: %s)",
    (includeCursorVersion) => {
      const other = path.join(tmpDir, "other");
      stampMemorySkeleton(other);
      fs.writeFileSync(path.join(other, ".trellis/.developer"), "name=other-project\n");
      fs.writeFileSync(path.join(tmpDir, ".trellis/.developer"), "name=cursor-project\n");
      const { text } = hook("cursor", "cursor-workspace", "startup", {
        ZCODE_PROJECT_DIR: other,
        CODEX_PROJECT_DIR: other,
        CLAUDE_PROJECT_DIR: other,
      }, includeCursorVersion);
      expect(text).toContain("Developer: cursor-project");
      expect(
        JSON.parse(fs.readFileSync(path.join(tmpDir, ".trellis/.runtime/hooks/cursor.json"), "utf8")),
      ).toMatchObject({ platform: "cursor", last_status: "ok" });
      expect(fs.existsSync(path.join(other, ".trellis/.runtime"))).toBe(false);
    },
  );

  it("keeps Cursor error diagnostics in its resolved project", () => {
    const other = path.join(tmpDir, "other");
    stampMemorySkeleton(other);
    const hookPath = path.join(tmpDir, ".cursor/hooks/session-start.py");
    fs.mkdirSync(path.dirname(hookPath), { recursive: true });
    fs.copyFileSync(SHARED_HOOK, hookPath);
    fs.writeFileSync(
      path.join(tmpDir, ".trellis/scripts/common/active_task.py"),
      'raise RuntimeError("context import failed")\n',
    );
    const result = spawnSync(PYTHON_CMD, ["-X", "utf8", hookPath], {
      cwd: tmpDir,
      encoding: "utf8",
      input: JSON.stringify({ cwd: tmpDir, source: "startup" }),
      env: {
        ...process.env,
        CURSOR_PROJECT_DIR: "",
        ZCODE_PROJECT_DIR: other,
        CODEX_PROJECT_DIR: other,
        CLAUDE_PROJECT_DIR: other,
      },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("RuntimeError: context import failed");
    expect(
      JSON.parse(fs.readFileSync(path.join(tmpDir, ".trellis/.runtime/hooks/cursor.json"), "utf8")),
    ).toMatchObject({ platform: "cursor", last_status: "error", last_error_category: "RuntimeError" });
    expect(fs.existsSync(path.join(other, ".trellis/.runtime"))).toBe(false);
  });

  it("does not misclassify a Codex hook nested under a .cursor ancestor directory", () => {
    const nested = path.join(tmpDir, ".cursor/worktrees/demo");
    stampMemorySkeleton(nested);
    fs.writeFileSync(path.join(nested, ".trellis/.developer"), "name=nested-codex\n");
    const hookPath = path.join(nested, ".codex/hooks/session-start.py");
    fs.mkdirSync(path.dirname(hookPath), { recursive: true });
    fs.copyFileSync(SHARED_HOOK, hookPath);
    const result = spawnSync(PYTHON_CMD, ["-X", "utf8", hookPath], {
      cwd: nested,
      encoding: "utf8",
      input: JSON.stringify({ cwd: nested, source: "startup", session_id: "codex-in-cursor-tree" }),
      env: { ...process.env, CURSOR_PROJECT_DIR: "", CODEX_PROJECT_DIR: nested },
    });
    expect(result.status, result.stderr).toBe(0);
    const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(parsed).toHaveProperty("hookSpecificOutput");
    expect(parsed).not.toHaveProperty("additional_context");
    expect(
      JSON.parse(fs.readFileSync(path.join(nested, ".trellis/.runtime/hooks/codex.json"), "utf8")),
    ).toMatchObject({ platform: "codex", last_status: "ok" });
    expect(fs.existsSync(path.join(nested, ".trellis/.runtime/hooks/cursor.json"))).toBe(false);
  });

  it("ignores whitespace CURSOR_PROJECT_DIR and falls back to payload cwd over process cwd", () => {
    const other = path.join(tmpDir, "other");
    stampMemorySkeleton(other);
    fs.writeFileSync(path.join(other, ".trellis/.developer"), "name=other-project\n");
    fs.writeFileSync(path.join(tmpDir, ".trellis/.developer"), "name=cursor-project\n");
    const hookPath = path.join(tmpDir, ".cursor/hooks/session-start.py");
    fs.mkdirSync(path.dirname(hookPath), { recursive: true });
    fs.copyFileSync(SHARED_HOOK, hookPath);
    const result = spawnSync(PYTHON_CMD, ["-X", "utf8", hookPath], {
      cwd: other,
      encoding: "utf8",
      input: JSON.stringify({ cwd: tmpDir, source: "startup", session_id: "ws-cursor", cursor_version: "3.28.7" }),
      env: {
        ...process.env,
        CURSOR_PROJECT_DIR: "   ",
        ZCODE_PROJECT_DIR: other,
        CODEX_PROJECT_DIR: other,
        CLAUDE_PROJECT_DIR: other,
      },
    });
    expect(result.status, result.stderr).toBe(0);
    const parsed = JSON.parse(result.stdout) as { hookSpecificOutput?: { additionalContext?: string } };
    expect(parsed.hookSpecificOutput?.additionalContext).toContain("Developer: cursor-project");
    expect(
      JSON.parse(fs.readFileSync(path.join(tmpDir, ".trellis/.runtime/hooks/cursor.json"), "utf8")),
    ).toMatchObject({ platform: "cursor", last_status: "ok" });
    expect(fs.existsSync(path.join(other, ".trellis/.runtime"))).toBe(false);
  });

  it("preserves cursor_version platform on early error without writing diagnostics to inherited outer project", () => {
    const other = path.join(tmpDir, "other");
    stampMemorySkeleton(other);
    const hookPath = path.join(tmpDir, "session-start.py");
    fs.copyFileSync(SHARED_HOOK, hookPath);
    fs.writeFileSync(
      path.join(tmpDir, ".trellis/scripts/common/active_task.py"),
      'raise RuntimeError("early cursor error")\n',
    );
    const result = spawnSync(PYTHON_CMD, ["-X", "utf8", hookPath], {
      cwd: tmpDir,
      encoding: "utf8",
      input: JSON.stringify({ cwd: null, source: "startup", cursor_version: "3.28.7" }),
      env: {
        ...process.env,
        CURSOR_PROJECT_DIR: "",
        ZCODE_PROJECT_DIR: other,
        CODEX_PROJECT_DIR: other,
        CLAUDE_PROJECT_DIR: other,
      },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("RuntimeError: early cursor error");
    expect(
      JSON.parse(fs.readFileSync(path.join(tmpDir, ".trellis/.runtime/hooks/cursor.json"), "utf8")),
    ).toMatchObject({ platform: "cursor", last_status: "error", last_error_category: "RuntimeError" });
    expect(fs.existsSync(path.join(other, ".trellis/.runtime"))).toBe(false);

    // Also cover the pre-resolution failure branch where _LAST_PROJECT_DIR is still None.
    const probe = [
      "import importlib.util, io, sys",
      "hook_path = sys.argv[1]",
      "sys.argv = [hook_path]",
      "spec = importlib.util.spec_from_file_location('ss_early', hook_path)",
      "mod = importlib.util.module_from_spec(spec)",
      "spec.loader.exec_module(mod)",
      "sys.stdin = io.StringIO('{\"cwd\": null, \"cursor_version\": \"3.28.7\"}')",
      "def boom(_p): raise RuntimeError('before project dir')",
      "mod._resolve_project_dir = boom",
      "try:",
      "    mod._main_impl()",
      "except RuntimeError as exc:",
      "    platform = mod._LAST_PLATFORM or mod._detect_platform({})",
      "    assert platform == 'cursor', platform",
      "    assert mod._LAST_PROJECT_DIR is None",
      "    project_path = mod._LAST_PROJECT_DIR",
      "    if project_path is None and platform not in {'antigravity', 'cursor', 'trae', None}:",
      "        raise AssertionError('unexpected env fallback')",
    ].join("\n");
    const early = spawnSync(PYTHON_CMD, ["-X", "utf8", "-c", probe, hookPath], {
      cwd: tmpDir,
      encoding: "utf8",
      env: { ...process.env, CURSOR_PROJECT_DIR: "", ZCODE_PROJECT_DIR: other },
    });
    expect(early.status, early.stderr).toBe(0);
    expect(fs.existsSync(path.join(other, ".trellis/.runtime"))).toBe(false);
  });

  it("uses Codex's nested output contract without a duplicate compatibility field", () => {
    // Use a neutral script path so the CODEX_PROJECT_DIR environment variable,
    // rather than the install directory name, proves platform detection.
    const hookPath = path.join(tmpDir, "session-start.py");
    fs.copyFileSync(SHARED_HOOK, hookPath);
    const result = spawnSync(PYTHON_CMD, [hookPath], {
      cwd: tmpDir,
      encoding: "utf-8",
      input: JSON.stringify({
        cwd: tmpDir,
        source: "startup",
        session_id: "codex-contract",
      }),
      env: { ...process.env, CODEX_PROJECT_DIR: tmpDir },
    });
    // The copied template is the same shared hook used by the Codex asset.
    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(parsed).toHaveProperty("hookSpecificOutput");
    expect(parsed).not.toHaveProperty("additional_context");
  });

  it("OpenCode session-utils matches the same listing contract", () => {
    const text = buildSessionContext({ directory: tmpDir });
    assertMemoryPayload(text);
    expect(text).toContain("/mini-trellis:remember");
    expect(text).not.toContain("$mini-trellis-remember");
  });

  it("restores only the selected task state after compact and does not load its history", () => {
    writeCurrentTask(tmpDir);
    bind(tmpDir,"claude","task-restore");
    const first = hook("claude", "task-restore").text;
    expect(first).toContain("Current task: Current task");
    expect(first).toContain("inspection only");
    expect(first).toContain("1. Check the contract");
    expect(first).toContain("Compare the cited section");
    expect(first).toContain("Goal: Verify the current contract.");
    expect(first.match(/^Goal: (.*)$/m)?.[1].length).toBeLessThanOrEqual(200);
    expect(first).not.toContain("long task background ".repeat(10));
    expect(first).not.toContain("Full old task history");

    const compact = hook("claude", "task-restore", "compact").text;
    expect(compact).toContain("Current task: Current task");
    expect(compact).toContain("inspection only");
    expect(compact).not.toContain("Full old task history");
  });

  it("does not scan old task records when no task is selected", () => {
    writeCurrentTask(tmpDir);
    fs.writeFileSync(path.join(tmpDir, ".trellis", ".current-task"),"task-one");
    const text = hook("claude", "no-selected-task").text;
    expect(text).not.toContain("<current-task>");
    expect(text).not.toContain("Current task: Current task");
  });

  it("isolates windows, ignores inherited project hints, and never broadcasts legacy state", () => {
    writeCurrentTask(tmpDir, "alpha");
    writeCurrentTask(tmpDir, "beta");
    const other = path.join(tmpDir, "other");
    stampMemorySkeleton(other);
    fs.writeFileSync(path.join(tmpDir, ".trellis/.current-task"), "beta");
    bind(tmpDir, "codex", "one", "alpha");
    bind(tmpDir, "codex", "two", "beta");
    const env = { CODEX_PROJECT_DIR: tmpDir, ZCODE_PROJECT_DIR: other };
    expect(hook("codex", "one", "compact", env).text).toContain("alpha.md");
    expect(hook("codex", "two", "resume", env).text).toContain("beta.md");
    expect(hook("codex", "three", "compact", env).text).not.toContain(
      "<current-task>",
    );
    expect(hook("codex", "one", "clear", env).text).not.toContain(
      "<current-task>",
    );
    expect(hook("codex", "one", "resume", env).text).toContain("alpha.md");
    expect(
      hook("codex", "one", "compact", { CODEX_PROJECT_DIR: other }).text,
    ).toBe("");
    expect(fs.existsSync(path.join(other, ".trellis/.runtime"))).toBe(false);
    fs.writeFileSync(path.join(tmpDir, ".trellis/tasks/alpha.md"), "bad");
    expect(hook("codex", "one", "compact", env).text).toContain(
      "Task recovery failed",
    );
    expect(
      fs.readFileSync(path.join(tmpDir, ".trellis/.current-task"), "utf8"),
    ).toBe("beta");
  });

  it("OpenCode restores the selected task without including its long background", () => {
    writeCurrentTask(tmpDir);
    const text = buildSessionContext({ directory: tmpDir });
    expect(text).toContain("Current task: Current task");
    expect(text).toContain("inspection only");
    expect(text).toContain("Compare the cited section");
    expect(text).toContain("Goal: Verify the current contract.");
    expect(text.match(/^Goal: (.*)$/m)?.[1].length).toBeLessThanOrEqual(200);
    expect(text).not.toContain("long task background ".repeat(10));
    expect(text).not.toContain("Full old task history");
  });

  it("keeps pause and permission visible with long task content across Python hosts and OpenCode", () => {
    writeCurrentTask(tmpDir);
    const file = path.join(tmpDir, ".trellis/tasks/task-one.md");
    const task = parseTask(fs.readFileSync(file, "utf8"));
    task.title = "Long title ".repeat(2000);
    task.scope = "Long scope ".repeat(2000);
    task.steps[0].check = "Long check ".repeat(2000);
    task.status = "paused";
    fs.writeFileSync(file, renderTask(task));
    const expected = taskStartupContext(tmpDir);
    for (const host of ["claude", "codex", "codebuddy", "zcode"]) {
      if(["claude","codex"].includes(host))bind(tmpDir,host,`bounded-${host}`);
      const text = hook(host, `bounded-${host}`, "compact").text;
      expect(text.length).toBeLessThanOrEqual(4000);
      expect(text).toContain(expected);
      expect(text).toContain("STOP: task paused");
      expect(text).toContain("inspection only");
    }
    expect(buildSessionContext({directory: tmpDir})).toContain(expected);
  });

  it.each(["0", "1"])(
    "OpenCode deduplicates and restores ephemeral context in headless=%s without changing stored user text",
    (nonInteractive) => {
      const moduleUrl = pathToFileURL(
        path.join(CLI_ROOT, "src/templates/opencode/plugins/session-start.js"),
      ).href;
      const result = execFileSync(process.execPath, ["--input-type=module"], {
        cwd: tmpDir,
        encoding: "utf8",
        env: {
          ...process.env,
          TRELLIS_HOOKS: "1",
          TRELLIS_DISABLE_HOOKS: "0",
          OPENCODE_NON_INTERACTIVE: nonInteractive,
        },
        input: `
        import plugin from ${JSON.stringify(moduleUrl)};
        import { writeFileSync, readFileSync } from 'node:fs';
        const handlers = await plugin({ directory: process.cwd() });
        const transform = handlers['experimental.chat.messages.transform'];
        await transform({}, { messages: [] });
        const emptyRuntime = JSON.parse(readFileSync('.trellis/.runtime/hooks/opencode.json', 'utf8'));
        const original = { info: { role: 'user', sessionID: 'fixture', agent: 'build' }, parts: [{ type: 'text', text: 'User request' }] };
        const output = { messages: [original] };
        await transform({}, output);
        await transform({}, output);
        const compacted = { messages: [original] };
        await transform({}, compacted);
        const stale = { type: 'text', synthetic: true, text: '<session-context>\\nmini-trellis SessionStart context. stale' };
        const retained = { messages: [{ ...original, parts: [stale, ...output.messages[0].parts] }] };
        const storedParts = retained.messages[0].parts;
        await transform({}, retained);
        writeFileSync('.trellis/.developer', 'name=changed-entry\\n');
        await transform({}, output);
        process.stdout.write(JSON.stringify({ original, emptyRuntime, messages: output.messages, compacted: compacted.messages, retained: retained.messages, storedParts }));
      `,
      });
      const value = JSON.parse(result);
      expect(value.emptyRuntime.last_status).toBe("skipped");
      expect(value.emptyRuntime.last_output_chars).toBe(0);
      expect(value.original.parts).toEqual([
        { type: "text", text: "User request" },
      ]);
      expect(value.messages[0].parts).toHaveLength(2);
      expect(value.messages[0].parts[0].text).toContain(
        "Developer: changed-entry",
      );
      expect(value.compacted[0].parts).toHaveLength(2);
      expect(value.retained[0].parts).toHaveLength(2);
      expect(value.retained[0].parts[0].text).not.toContain("context. stale");
      expect(value.storedParts).toHaveLength(3);
      assertMemoryPayload(value.messages[0].parts[0].text);
    },
  );

  it("renders complete catalog lines within budget, counts missing targets and refreshes changed entries", () => {
    const index = path.join(tmpDir, ".trellis/index.md");
    const first = "- .trellis/research/hot-topic.md — when changing the hot path";
    const next = "- .trellis/spec/guides/index.md — " + "目录".repeat(70);
    const missing = "- docs/vanished.md — old location";
    fs.writeFileSync(index, [first, ...Array<string>(15).fill(next), missing].join("\n"));
    for (const text of [hook("codex", "catalog").text, buildSessionContext({ directory: tmpDir })]) {
      const start = text.indexOf(first);
      const catalog = text.slice(start, text.indexOf("\n</current-state>", start)).trimEnd();
      expect(start).toBeGreaterThan(0);
      expect([...catalog].length).toBeLessThanOrEqual(1200);
      expect(catalog).not.toContain("vanished.md");
      const repeated = catalog.split("\n").slice(1, -2);
      expect(repeated.length).toBeGreaterThan(0);
      expect(repeated.every((line: string) => line === next)).toBe(true);
      expect(catalog).toContain("Skipped 1 invalid catalog entry.");
      expect(catalog).toContain(".trellis/index.md (lines 17)");
      expect(catalog).toContain("More entries: open .trellis/index.md");
    }
    expect(hook("codex", "catalog").data).toEqual({});
    fs.writeFileSync(index, first);
    expect(hook("codex", "catalog").text).toContain(first);
    expect(buildSessionContext({ directory: tmpDir })).not.toContain(next);
  });

  it("renders hand-written bullets and links to project or child project documentation", () => {
    for (const file of ["packages/core/package.json", "packages/core/README.md", "service/.git", "service/docs/start here.md"]) {
      const target = path.join(tmpDir, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, "");
    }
    fs.writeFileSync(path.join(tmpDir, ".trellis/index.md"), [
      "# Knowledge",
      "- .trellis/research/hot-topic.md — ordinary",
      "* `packages/core/README.md` - public API",
      "+ [start the service](<service/docs/start here.md>)",
      "- [Service Guide](service/docs/start%20here.md#top?v=1) — read before deploy",
    ].join("\n"));
    for (const text of [hook("codex", "manual-catalog").text, buildSessionContext({ directory: tmpDir })]) {
      expect(text).toContain(
        "- .trellis/research/hot-topic.md — ordinary\n" +
          "- packages/core/README.md — public API\n" +
          "- service/docs/start here.md — start the service\n" +
          "- service/docs/start here.md — Service Guide — read before deploy",
      );
      expect(text).not.toContain("invalid catalog");
    }
  });

  it("reports bounded source line numbers and falls back to spec when no catalog entry survives", () => {
    const vendor = path.join(tmpDir, "node_modules/example");
    fs.mkdirSync(vendor, { recursive: true });
    fs.writeFileSync(path.join(vendor, "package.json"), "{}");
    fs.writeFileSync(path.join(vendor, "README.md"), "# vendor");
    fs.writeFileSync(path.join(tmpDir, "other.md"), "# Root document");
    let unsupported = ".trellis/research/alias.md";
    try {
      fs.symlinkSync(path.join(tmpDir, "other.md"), path.join(tmpDir, unsupported));
    } catch (error) {
      if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      unsupported = "other.md";
    }
    fs.writeFileSync(path.join(tmpDir, ".trellis/index.md"), [
      "# Knowledge", "", "* [gone](docs/moved.md)", "- bad separator", "",
      "- node_modules/example/README.md - vendor", `- ${unsupported} — other`, "+",
    ].join("\n"));
    for (const text of [hook("codex", "invalid-catalog").text, buildSessionContext({ directory: tmpDir })]) {
      expect(text).toContain("- .trellis/spec/guides/index.md");
      expect(text).toContain("Skipped 5 invalid catalog entries. See .trellis/index.md (lines 3, 4, 6, …).");
      expect(text).not.toContain("alias.md");
      expect(text).not.toContain("node_modules/example/README.md");
    }
  });

  it("rejects catalog targets and sources redirected through links or Windows junctions", () => {
    const index = path.join(tmpDir, ".trellis/index.md");
    const vendor = path.join(tmpDir, "node_modules/example");
    const docs = path.join(tmpDir, "docs");
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "mini-trellis-catalog-outside-"));
    try {
      for (const directory of [vendor, docs, path.join(outside, "docs")]) {
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, "README.md"), "# Documentation\n");
      }
      fs.writeFileSync(path.join(tmpDir, "other.md"), "- .trellis/research/hot-topic.md — unsafe index\n");
      fs.writeFileSync(path.join(vendor, "index.md"), "- .trellis/research/hot-topic.md — unsafe index\n");
      fs.writeFileSync(path.join(outside, "docs/index.md"), "- .trellis/research/hot-topic.md — unsafe index\n");
      const linkType = process.platform === "win32" ? "junction" : "dir";
      fs.symlinkSync(vendor, path.join(tmpDir, ".trellis/research/vendor-alias"), linkType);
      fs.symlinkSync(path.join(outside, "docs"), path.join(tmpDir, ".trellis/research/outside-alias"), linkType);
      fs.symlinkSync(docs, path.join(vendor, "docs"), linkType);
      fs.writeFileSync(index, [
        "- .trellis/research/vendor-alias/README.md — redirected vendor",
        "- .trellis/research/outside-alias/README.md — redirected outside",
        "- node_modules/example/docs/README.md — disguised vendor",
      ].join("\n"));
      const text = hook("codex", "linked-targets").text;
      expect(text).toContain("Skipped 3 invalid catalog entries.");
      expect(text).toContain("- .trellis/spec/guides/index.md");
      expect(text).not.toContain("redirected");

      // Directory junctions exercise index-source validation even without file-symlink privileges.
      const linkedRoot = path.join(tmpDir, "linked-catalog-project");
      const linkedVendor = path.join(linkedRoot, "node_modules/example");
      fs.mkdirSync(linkedVendor, { recursive: true });
      fs.writeFileSync(path.join(linkedVendor, "index.md"), "- docs/README.md — unsafe index\n");
      const linkedTrellis = path.join(linkedRoot, ".trellis");
      const script = path.join(tmpDir, ".trellis/scripts/common/knowledge_catalog.py");
      for (const target of [linkedVendor, path.join(outside, "docs")]) {
        fs.symlinkSync(target, linkedTrellis, linkType);
        const linked = execFileSync(PYTHON_CMD, ["-I", "-X", "utf8", script], {
          cwd: linkedRoot, input: "", encoding: "utf8", timeout: 3000,
        });
        expect(linked).toBe("Could not read .trellis/index.md.\n");
        if (process.platform === "win32") fs.rmdirSync(linkedTrellis);
        else fs.unlinkSync(linkedTrellis);
      }
      fs.unlinkSync(index);
      for (const target of [path.join(tmpDir, "other.md"), path.join(vendor, "index.md"), path.join(outside, "docs/index.md")]) {
        try {
          fs.symlinkSync(target, index);
        } catch (error) {
          if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
          // Directory junctions above still exercise real link resolution on Windows.
          break;
        }
        const linked = hook("codex", `linked-index-${path.basename(path.dirname(target))}`).text;
        expect(linked).toContain("Could not read .trellis/index.md.");
        expect(linked).toContain("- .trellis/spec/guides/index.md");
        expect(linked).not.toContain("unsafe index");
        fs.unlinkSync(index);
      }
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("keeps the entry when an inherited hook runs against older project scripts", () => {
    fs.unlinkSync(path.join(tmpDir, ".trellis/scripts/common/knowledge_catalog.py"));
    for (const text of [hook("codex", "old-project").text, buildSessionContext({ directory: tmpDir })]) {
      expect(text).toContain("Open .trellis/index.md if present, or the relevant .trellis/spec/ index.");
    }
    expect(hook("codex", "old-project", "compact").text).toContain("$mini-trellis-remember");
    // OpenCode and Pi fall back silently without leaking Python's missing-file stderr.
    const opencodeUrl = pathToFileURL(
      path.join(CLI_ROOT, "src/templates/opencode/lib/session-utils.js"),
    ).href;
    const ocRun = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", `import { buildSessionContext } from ${JSON.stringify(opencodeUrl)}; process.stdout.write(buildSessionContext({ directory: process.cwd() }));`],
      { cwd: tmpDir, encoding: "utf8" },
    );
    expect(ocRun.status).toBe(0);
    expect(ocRun.stdout).toContain("Open .trellis/index.md if present");
    expect(ocRun.stderr).not.toContain("can't open file");

    const piSource = fs.readFileSync(
      path.join(CLI_ROOT, "src/templates/pi/extensions/mini-trellis/index.ts.txt"),
      "utf8",
    );
    const piCode = transpileModule(piSource, { compilerOptions: { module: ModuleKind.ESNext } }).outputText;
    const piRun = spawnSync(
      process.execPath,
      ["--input-type=module"],
      {
        cwd: tmpDir,
        encoding: "utf8",
        env: { ...process.env, TRELLIS_SUBAGENT_CHILD: "0" },
        input: `
          const { default: extension } = await import(${JSON.stringify(`data:text/javascript;base64,${Buffer.from(piCode).toString("base64")}`)});
          const handlers = {};
          extension({ on(name, handler) { handlers[name] = handler; } });
          process.stdout.write(handlers.before_agent_start({ systemPrompt: '' }).systemPrompt);
        `,
      },
    );
    expect(piRun.status).toBe(0);
    expect(piRun.stdout).toContain("Open .trellis/index.md if present");
    expect(piRun.stderr).not.toContain("can't open file");
  });

  it("enforces the 65536-byte read cap on multi-byte UTF-8 catalogs", () => {
    const valid = "- .trellis/research/hot-topic.md — valid entry";
    const filler = "# " + "汉".repeat(120);
    // ~24000 chars but > 72000 UTF-8 bytes so a char-only cap would miss partial truncation.
    const lines = [valid, ...Array<string>(210).fill(filler)];
    const content = lines.join("\n") + "\n";
    expect(Buffer.byteLength(content, "utf8")).toBeGreaterThan(65536);
    expect(content.length).toBeLessThan(65536);
    fs.writeFileSync(path.join(tmpDir, ".trellis/index.md"), content, "utf8");
    const script = path.join(tmpDir, ".trellis/scripts/common/knowledge_catalog.py");
    // Run via runpy without -I so PYTHONIOENCODING=ascii takes effect without putting common/types.py on sys.path[0].
    const run = spawnSync(
      PYTHON_CMD,
      ["-c", "import runpy, sys; runpy.run_path(sys.argv[1], run_name='__main__')", script],
      {
        cwd: tmpDir,
        input: "",
        encoding: "utf8",
        env: { ...process.env, PYTHONIOENCODING: "ascii" },
      },
    );
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain(valid);
    expect(run.stdout).toContain("More entries: open .trellis/index.md");
    expect(run.stdout).not.toContain("\r\n");
  });

  it("keeps a complete navigation pointer when the entire hook exceeds its budget", () => {
    const backend = path.join(tmpDir, ".trellis/spec/backend");
    fs.mkdirSync(backend, { recursive: true });
    fs.writeFileSync(path.join(backend, "index.md"), "# Backend\n");
    const packages = Array.from({ length: 180 }, (_, i) =>
      `  long-workspace-package-${i}:\n    path: pkgs/p${i}`);
    fs.writeFileSync(path.join(tmpDir, ".trellis/config.yaml"), ["packages:", ...packages].join("\n"));
    for (const text of [hook("codex", "many-packages").text, buildSessionContext({ directory: tmpDir })]) {
      expect(text.length).toBeLessThanOrEqual(4000);
      expect(text).toContain("[mini-trellis context truncated; open .trellis/index.md or .trellis/spec/]");
      expect(text).not.toContain("Monorepo packages: long-workspace-package");
      expect(text.endsWith("</ready>")).toBe(true);
    }
  });

  it("preserves paused task permissions alongside a full catalog and oversized monorepo warning", () => {
    writeCurrentTask(tmpDir);
    const taskFile = path.join(tmpDir, ".trellis/tasks/task-one.md");
    const task = parseTask(fs.readFileSync(taskFile, "utf8"));
    task.status = "paused";
    fs.writeFileSync(taskFile, renderTask(task));
    const expected = `<current-task>\n${taskStartupContext(tmpDir)}\n</current-task>`;
    const prefix = "- .trellis/research/hot-topic.md — ";
    fs.writeFileSync(path.join(tmpDir, ".trellis/index.md"), prefix + "k".repeat(1200 - prefix.length));
    const backend = path.join(tmpDir, ".trellis/spec/backend");
    fs.mkdirSync(backend, { recursive: true });
    fs.writeFileSync(path.join(backend, "index.md"), "# Backend\n");
    // Exercise cuts after, within, and before the task block.
    for (const count of [40, 60, 180]) {
      const packages = Array.from({ length: count }, (_, i) =>
        `  long-workspace-package-${i}:\n    path: pkgs/p${i}`);
      fs.writeFileSync(path.join(tmpDir, ".trellis/config.yaml"), ["packages:", ...packages].join("\n"));
      bind(tmpDir,"codex",`combined-budget-${count}`);
      const pyText = hook("codex", `combined-budget-${count}`, "compact").text;
      const ocText = buildSessionContext({ directory: tmpDir });
      for (const text of [pyText, ocText]) {
        expect(text.length).toBeLessThanOrEqual(4000);
        expect(text).toContain(expected);
        expect(text).toContain("STOP: task paused");
        expect(text).toContain("inspection only");
        expect(text).toContain("mini-trellis mem docs");
        expect(text).toContain("mini-trellis mem search");
        for (const tag of ["session-context", "current-state", "current-task", "guidelines", "ready"]) {
          expect(text.match(new RegExp(`<${tag}>`, "g"))).toHaveLength(1);
          expect(text.match(new RegExp(`</${tag}>`, "g"))).toHaveLength(1);
        }
        expect(text).not.toContain("<migration-warning>");
        expect(text).toContain("\n[mini-trellis context truncated; open .trellis/index.md or .trellis/spec/]\n");
        expect(text.endsWith("</ready>")).toBe(true);
      }
      expect(pyText).toContain("This SessionStart follows compact.");
    }

    // An oversized dynamic state header (e.g. 5000-char developer name) must also stay bounded without breaking tags.
    fs.writeFileSync(path.join(tmpDir, ".trellis/.developer"), `name=${"dev".repeat(1700)}\n`);
    fs.writeFileSync(path.join(tmpDir, ".trellis/config.yaml"), 'session_commit_message: "[mini-trellis] journal"\n');
    bind(tmpDir,"codex","long-header-compact");
    const longHeaderPy = hook("codex", "long-header-compact", "compact").text;
    const longHeaderOc = buildSessionContext({ directory: tmpDir });
    for (const text of [longHeaderPy, longHeaderOc]) {
      expect(text.length).toBeLessThanOrEqual(4000);
      expect(text).toContain(expected);
      expect(text).toContain("STOP: task paused");
      expect(text).toContain("inspection only");
      expect(text).toContain("mini-trellis mem docs");
      for (const tag of ["session-context", "current-state", "current-task", "guidelines", "ready"]) {
        expect(text.match(new RegExp(`<${tag}>`, "g"))).toHaveLength(1);
        expect(text.match(new RegExp(`</${tag}>`, "g"))).toHaveLength(1);
      }
      expect(text).toContain("\n[mini-trellis context truncated; open .trellis/index.md or .trellis/spec/]\n");
      expect(text.endsWith("</ready>")).toBe(true);
    }
    expect(longHeaderPy).toContain("This SessionStart follows compact.");
  });

  it("Pi discovers nested monorepo spec indexes when .trellis/index.md is absent", () => {
    for (const rel of [".trellis/spec/pkg-a/backend/index.md", ".trellis/spec/pkg-b/frontend/index.md"]) {
      const target = path.join(tmpDir, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, "# Spec\n");
    }
    const source = fs.readFileSync(
      path.join(CLI_ROOT, "src/templates/pi/extensions/mini-trellis/index.ts.txt"), "utf8",
    );
    const code = transpileModule(source, { compilerOptions: { module: ModuleKind.ESNext } }).outputText;
    const result = execFileSync(process.execPath, ["--input-type=module"], {
      cwd: tmpDir,
      encoding: "utf8",
      env: { ...process.env, TRELLIS_SUBAGENT_CHILD: "0" },
      input: `
        const { default: extension } = await import(${JSON.stringify(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)});
        const handlers = {};
        extension({ on(name, handler) { handlers[name] = handler; } });
        process.stdout.write(handlers.before_agent_start({ systemPrompt: '' }).systemPrompt);
      `,
    });
    expect(result).toContain("- .trellis/spec/guides/index.md");
    expect(result).toContain("- .trellis/spec/pkg-a/backend/index.md");
    expect(result).toContain("- .trellis/spec/pkg-b/frontend/index.md");
  });

  function runPiExtension(scenario: string): string {
    const source = fs.readFileSync(
      path.join(CLI_ROOT, "src/templates/pi/extensions/mini-trellis/index.ts.txt"),
      "utf8",
    );
    const code = transpileModule(source, {
      compilerOptions: { module: ModuleKind.ESNext },
    }).outputText;
    return execFileSync(process.execPath, ["--input-type=module"], {
      cwd: tmpDir,
      encoding: "utf8",
      env: { ...process.env, TRELLIS_SUBAGENT_CHILD: "0" },
      input: `
        const { default: extension } = await import(${JSON.stringify(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)});
        const handlers = {};
        extension({ on(name, handler) { handlers[name] = handler; } });
        ${scenario}
      `,
    });
  }

  it("Pi caches catalog per session, refreshes on lifecycle boundaries, and keeps live task updates uncached", () => {
    writeCurrentTask(tmpDir);
    const initialTask = taskStartupContext(tmpDir);
    const firstEntry = "- .trellis/research/hot-topic.md — initial catalog reason";
    const nextEntry = "- .trellis/spec/guides/index.md — updated catalog reason";
    fs.writeFileSync(path.join(tmpDir, ".trellis/index.md"), firstEntry);
    const result = runPiExtension(`
      const fire = systemPrompt => handlers.before_agent_start({ systemPrompt }).systemPrompt;
      const first = fire('existing');
      const repeated = fire(first);
      const fs = await import('node:fs');
      fs.writeFileSync('.trellis/index.md', ${JSON.stringify(nextEntry)});
      const midSession = fire(first);
      const taskFile = '.trellis/tasks/task-one.md';
      fs.writeFileSync(taskFile, fs.readFileSync(taskFile, 'utf8').replace('- Permission: inspect_only', '- Permission: implement'));
      const permissionChanged = fire(midSession);
      handlers.session_compact();
      const compacted = fire('compacted');
      fs.unlinkSync('.trellis/index.md');
      handlers.session_start();
      const fallback = fire(compacted);
      process.stdout.write(JSON.stringify({ first, repeated, midSession, permissionChanged, compacted, fallback }));
    `);
    const value = JSON.parse(result);
    expect(value.first).toContain(firstEntry);
    expect(value.first).toContain(initialTask);
    expect(value.first.indexOf(firstEntry)).toBeLessThan(value.first.indexOf("</session-context>"));
    expect(value.repeated).toBe(value.first);
    // Catalog stays cached within the session; live task permission updates immediately.
    expect(value.midSession).toBe(value.first);
    expect(value.permissionChanged).toContain(firstEntry);
    expect(value.permissionChanged).toContain("implementation: allowed");
    expect(value.permissionChanged).not.toContain("inspection only");
    for (const text of [value.permissionChanged, value.compacted, value.fallback]) {
      expect(text.match(/<mini-trellis-startup>/g)).toHaveLength(1);
      expect(text.match(/<current-task>/g)).toHaveLength(1);
      expect(text).toContain("implementation: allowed");
      expect(text).not.toContain("inspection only");
    }
    assertMemoryPayload(value.compacted);
    assertMemoryPayload(value.fallback);
    expect(value.compacted).toContain(nextEntry);
    expect(value.compacted).not.toContain(firstEntry);
    expect(value.fallback).toContain("- .trellis/spec/guides/index.md");
    expect(value.fallback).not.toContain(nextEntry);
  });

  it("preserves OMP prompt blocks and refreshes the mini block on session changes", () => {
    const result = runPiExtension(`
      const fs = await import('node:fs');
      const fire = systemPrompt =>
        handlers.before_agent_start({ systemPrompt: Object.freeze(systemPrompt) }).systemPrompt;
      const base = ['tool catalog', 'tool routes', '<session-context>other</session-context>'];
      const first = fire(base);
      const chained = [...first, 'later extension'];
      const repeated = fire(chained);
      let current = repeated;
      const changes = [];
      for (const name of ['session_switch', 'session_branch', 'session_clear']) {
        fs.writeFileSync('.trellis/index.md', '- .trellis/spec/guides/mini-memory.md — ' + name);
        const before = fire(current);
        handlers[name]({ type: name });
        const after = fire(before);
        changes.push({ name, before, after });
        current = after;
      }
      process.stdout.write(JSON.stringify({ first, repeated, changes }));
    `);
    const { first, repeated, changes } = JSON.parse(result);
    const base = ["tool catalog", "tool routes", "<session-context>other</session-context>"];
    expect(first).toEqual([...base, expect.stringContaining("<mini-trellis-startup>")]);
    assertMemoryPayload(first[3]);
    expect(repeated).toEqual([...first, "later extension"]);
    for (const { name, before, after } of changes) {
      expect(before[3]).not.toContain(name);
      expect(after).toEqual([...base, expect.stringContaining(name), "later extension"]);
    }
  });

  it("Pi writes structured systemPromptOptions.sections and keeps live task updates uncached", () => {
    writeCurrentTask(tmpDir);
    const result = runPiExtension(`
      const fireSections = (extraSections = {}) => {
        const systemPromptOptions = { sections: { ...extraSections } };
        let getterCalls = 0;
        const event = {
          systemPromptOptions,
          get systemPrompt() { getterCalls += 1; return 'rendered'; },
        };
        const ret = handlers.before_agent_start(event);
        return { ret, sections: systemPromptOptions.sections, getterCalls };
      };
      const first = fireSections({ other: 'keep-me' });
      const fs = await import('node:fs');
      fs.writeFileSync('.trellis/index.md', '- .trellis/spec/guides/mini-memory.md — post-compact-catalog-entry');
      const taskFile = '.trellis/tasks/task-one.md';
      fs.writeFileSync(taskFile, fs.readFileSync(taskFile, 'utf8').replace('- Permission: inspect_only', '- Permission: implement'));
      const midSession = fireSections({ other: 'keep-me' });
      handlers.session_compact();
      const afterCompact = fireSections({ other: 'keep-me' });
      const forcedSections = { other: 'keep-me' };
      const forcedRet = handlers.before_agent_start({
        systemPrompt: 'already forced',
        systemPromptOptions: { sections: forcedSections, forceSystemPrompt: 'already forced' },
      });
      process.stdout.write(JSON.stringify({ first, midSession, afterCompact, forcedRet, forcedSections }));
    `);
    const value = JSON.parse(result);
    expect(value.first.ret).toBeUndefined();
    expect(value.first.getterCalls).toBe(0);
    expect(value.first.sections.other).toBe("keep-me");
    expect(value.first.sections.mini_trellis).not.toContain("<mini-trellis-startup>");
    expect(value.first.sections.mini_trellis).toContain("inspection only");
    expect(value.midSession.sections.mini_trellis).not.toContain("post-compact-catalog-entry");
    expect(value.midSession.sections.mini_trellis).toContain("implementation: allowed");
    expect(value.afterCompact.sections.mini_trellis).toContain("post-compact-catalog-entry");
    expect(value.afterCompact.sections.mini_trellis).toContain("implementation: allowed");
    expect(value.forcedSections.mini_trellis).toBeUndefined();
    expect(value.forcedRet.systemPrompt).toContain("already forced");
    expect(value.forcedRet.systemPrompt).toContain("<mini-trellis-startup>");
  });

  it("retries a failed startup catalog on the next turn and caches the recovered entry", () => {
    const result = runPiExtension(`
      const fs = await import('node:fs');
      const script = '.trellis/scripts/common/knowledge_catalog.py';
      const original = fs.readFileSync(script);
      const fire = () => {
        const sections = {};
        handlers.before_agent_start({ systemPromptOptions: { sections } });
        return sections.mini_trellis;
      };
      fs.writeFileSync('.trellis/index.md', '- .trellis/spec/guides/mini-memory.md — recovered');
      fs.writeFileSync(script, 'raise SystemExit(1)');
      const failed = fire();
      fs.writeFileSync(script, original);
      const recovered = fire();
      fs.writeFileSync('.trellis/index.md', '');
      process.stdout.write(JSON.stringify({ failed, recovered, repeated: fire() }));
    `);
    const { failed, recovered, repeated } = JSON.parse(result);
    expect(failed).toContain("Open .trellis/index.md if present");
    expect(recovered).toContain("mini-memory.md — recovered");
    expect(repeated).toBe(recovered);
  });

  it("Pi replaces changed task state and restores it after compaction", () => {
    writeCurrentTask(tmpDir);
    const source = fs.readFileSync(
      path.join(
        CLI_ROOT,
        "src/templates/pi/extensions/mini-trellis/index.ts.txt",
      ),
      "utf8",
    );
    const code = transpileModule(source, {
      compilerOptions: { module: ModuleKind.ESNext },
    }).outputText;
    const result = execFileSync(process.execPath, ["--input-type=module"], {
      cwd: tmpDir,
      encoding: "utf8",
      env: { ...process.env, TRELLIS_SUBAGENT_CHILD: "0" },
      input: `
        const { default: extension } = await import(${JSON.stringify(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)});
        const handlers = {};
        extension({ on(name, handler) { handlers[name] = handler; } });
        const fire = systemPrompt => handlers.before_agent_start({ systemPrompt }).systemPrompt;
        const first = fire('existing');
        const repeated = fire(first);
        const fs = await import('node:fs');
        const taskFile = '.trellis/tasks/task-one.md';
        fs.writeFileSync(taskFile, fs.readFileSync(taskFile, 'utf8').replace('- Permission: inspect_only', '- Permission: implement'));
        const changed = fire(first);
        process.stdout.write(JSON.stringify({ first, repeated, changed, compacted: fire('compacted') }));
      `,
    });
    const value = JSON.parse(result);
    expect(value.repeated).toBe(value.first);
    expect(value.changed.match(/<current-task>/g)).toHaveLength(1);
    expect(value.changed).toContain("implementation: allowed");
    expect(value.changed).not.toContain("inspection only");
    assertMemoryPayload(value.compacted);
    expect(value.first).toContain("/mini-trellis-remember");
    expect(value.compacted).toContain("/mini-trellis-remember");
    expect(value.compacted).not.toContain("/mini-trellis:remember");
    expect(value.compacted.startsWith("compacted")).toBe(true);
  });

  it("keeps the startup entry bounded with a large research directory", () => {
    const research = path.join(tmpDir, ".trellis/research");
    for (let i = 0; i < 1000; i++) {
      fs.writeFileSync(path.join(research, `topic-${i}.md`), `# Topic ${i}\n`);
    }
    const hookPath = path.join(tmpDir, ".claude/hooks/session-start.py");
    fs.mkdirSync(path.dirname(hookPath), { recursive: true });
    fs.copyFileSync(SHARED_HOOK, hookPath);
    const result = spawnSync(PYTHON_CMD, [hookPath], {
      cwd: tmpDir,
      encoding: "utf-8",
      input: JSON.stringify({
        cwd: tmpDir,
        source: "startup",
        session_id: "large",
      }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: tmpDir },
    });
    const parsed = JSON.parse(result.stdout) as {
      hookSpecificOutput?: { additionalContext?: string };
    };
    const text = parsed.hookSpecificOutput?.additionalContext ?? "";
    expect(result.status).toBe(0);
    expect(text.length).toBeLessThan(4000);
    expect(text).not.toContain("topic-999.md");
  });

  it("keeps startup dedupe state separate for parallel host sessions", () => {
    const hookPath = path.join(tmpDir, ".claude/hooks/session-start.py");
    fs.mkdirSync(path.dirname(hookPath), { recursive: true });
    fs.copyFileSync(SHARED_HOOK, hookPath);
    for (const sessionId of ["session-a", "session-b"]) {
      const result = spawnSync(PYTHON_CMD, [hookPath], {
        cwd: tmpDir,
        encoding: "utf-8",
        input: JSON.stringify({
          cwd: tmpDir,
          source: "startup",
          session_id: sessionId,
        }),
        env: { ...process.env, CLAUDE_PROJECT_DIR: tmpDir },
      });
      expect(result.status).toBe(0);
      expect(result.stdout).not.toBe("{}");
    }
    const files = fs.readdirSync(
      path.join(tmpDir, ".trellis/.runtime/context/claude"),
    );
    expect(files).toHaveLength(2);
  });

  it.each(["\n", "\r\n"])(
    "Pi reads the initialized developer record with %j line endings",
    (eol) => {
      fs.writeFileSync(
        path.join(tmpDir, ".trellis/.developer"),
        `name=tester${eol}initialized_at=2026-09-28${eol}`,
      );
      const workspace = path.join(tmpDir, ".trellis/workspace/tester");
      fs.mkdirSync(workspace, { recursive: true });
      fs.writeFileSync(
        path.join(workspace, "journal-1.md"),
        "# Older journal\n",
      );
      fs.writeFileSync(
        path.join(workspace, "journal-2.md"),
        "# Current journal\n",
      );
      const source = fs.readFileSync(
        path.join(
          CLI_ROOT,
          "src/templates/pi/extensions/mini-trellis/index.ts.txt",
        ),
        "utf-8",
      );
      const code = transpileModule(source, {
        compilerOptions: { module: ModuleKind.ESNext },
      }).outputText;
      const text = execFileSync(process.execPath, ["--input-type=module"], {
        cwd: tmpDir,
        encoding: "utf-8",
        env: { ...process.env, TRELLIS_SUBAGENT_CHILD: "0" },
        input: `
        const { default: extension } = await import(${JSON.stringify(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)});
        const handlers = {};
        extension({ on(name, handler) { handlers[name] = handler; } });
        process.stdout.write(handlers.before_agent_start({ systemPrompt: "existing" }).systemPrompt);
      `,
      });
      assertMemoryPayload(text);
      expect(text).not.toContain("Journal: .trellis/workspace/tester/journal-2.md");
      expect(text).not.toContain("initialized_at=");
    },
  );
});
