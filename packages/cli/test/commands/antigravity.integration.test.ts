import { exec, execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildDoctorReport } from "../../src/commands/doctor.js";
import { init } from "../../src/commands/init.js";
import { buildMigratePlan, migrate } from "../../src/commands/migrate.js";
import { buildRefreshPlan, runRefresh } from "../../src/commands/refresh.js";
import { createTask, renderTask, runTaskAction, taskStartupContext } from "../../src/commands/task.js";
import { projectStatus } from "../../src/commands/status.js";
import { uninstall } from "../../src/commands/uninstall.js";
import { getConfiguredPlatforms } from "../../src/configurators/index.js";
import { resetResolvedPythonCommand } from "../../src/configurators/shared.js";
import { setWriteMode } from "../../src/utils/file-writer.js";
import {
  hashContent,
  readManifest,
  writeManifest,
} from "../../src/utils/managed-manifest.js";

const config = ".agents/hooks.json";
const hook = ".agents/hooks/mini-trellis/session-start.py";
const skill = ".agents/skills/mini-trellis-remember/SKILL.md";
const runtime = ".trellis/.runtime/hooks/antigravity.json";
const group = "mini-trellis-session-start";
let temporary: string;
let cwd: string;

function write(relative: string, content: string): void {
  const file = path.join(cwd, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function read(relative: string): string {
  return fs.readFileSync(path.join(cwd, relative), "utf8");
}

function exists(relative: string): boolean {
  return fs.existsSync(path.join(cwd, relative));
}

function uninstallFixture(): Promise<void> {
  // This disposable, non-Git fixture contains an initialized developer journal.
  vi.stubEnv("TRELLIS_ALLOW_DIRTY_UNINSTALL", "1");
  return uninstall({ yes: true });
}

function install(): Promise<void> {
  return init({ antigravity: true, user: "AGY Test", yes: true });
}

function invoke(
  payload: { hookEventName?: string; [key: string]: unknown },
  env: NodeJS.ProcessEnv = {},
): string {
  const command = JSON.parse(read(config))[group][
    payload.hookEventName ?? "SessionStart"
  ][0].command as string;
  const result = spawnSync(command, {
    shell: true,
    cwd: path.join(cwd, ".agents"),
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

async function holdRecordingLock(
  command: string,
  lockName: string,
): Promise<() => Promise<void>> {
  const pythonCmd = command.slice(
    0,
    command.indexOf(" -X utf8 ./hooks/mini-trellis/session-start.py"),
  );
  const script = path.join(temporary, `hold-${lockName}.py`);
  fs.writeFileSync(
    script,
    [
      "import sys",
      "from pathlib import Path",
      "sys.path.insert(0, str(Path(sys.argv[1]) / '.trellis' / 'scripts'))",
      "from common.recording_lock import recording_lock",
      "with recording_lock(Path(sys.argv[1]), timeout=5.0, lock_name=sys.argv[2]):",
      "    print('locked', flush=True)",
      "    sys.stdin.read()",
    ].join("\n"),
  );
  const holder = spawn(`${pythonCmd} -X utf8 "${script}" "${cwd}" "${lockName}"`, {
    shell: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  holder.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const closed = new Promise<number | null>((resolve) =>
    holder.once("close", resolve),
  );
  const closeWithDeadline = async (): Promise<number | null> => {
    holder.stdin.end();
    const outcome = await Promise.race([
      closed,
      new Promise<"timeout">((resolve) =>
        setTimeout(() => resolve("timeout"), 2000),
      ),
    ]);
    if (outcome === "timeout") {
      if (process.platform === "win32" && holder.pid) {
        const taskkill = spawnSync(
          "taskkill",
          ["/pid", String(holder.pid), "/T", "/F"],
          {
            stdio: "ignore",
            timeout: 2000,
          },
        );
        if (taskkill.error) {
          stderr += `\ntaskkill error: ${taskkill.error.message}`;
        }
      } else {
        holder.kill("SIGKILL");
      }
      const killed = await Promise.race([
        closed,
        new Promise<"timeout">((resolve) =>
          setTimeout(() => resolve("timeout"), 1000),
        ),
      ]);
      return killed === "timeout" ? null : killed;
    }
    return outcome;
  };
  try {
    await new Promise<void>((resolve, reject) => {
      let stdout = "";
      const timer = setTimeout(() => reject(new Error("lock holder timed out")), 10000);
      holder.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
        if (stdout.includes("locked")) {
          clearTimeout(timer);
          resolve();
        }
      });
      holder.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      void closed.then((code) => {
        clearTimeout(timer);
        if (!stdout.includes("locked")) {
          reject(new Error(`lock holder exited (${code}): ${stderr}`));
        }
      });
    });
  } catch (error) {
    await closeWithDeadline();
    throw error;
  }
  return async () => {
    expect(await closeWithDeadline(), stderr).toBe(0);
  };
}

beforeEach(() => {
  temporary = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "mt-agy-")),
  );
  cwd = path.join(temporary, "项目 space");
  fs.mkdirSync(cwd);
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetResolvedPythonCommand();
  setWriteMode("ask");
  fs.rmSync(temporary, { recursive: true, force: true });
});

describe("Antigravity project integration", () => {
  it("updates the v0.4.3 lock dependency before adding Antigravity to a Codex project", async () => {
    await init({ codex: true, user: "AGY Test", yes: true });
    const relative = ".trellis/scripts/common/recording_lock.py";
    const legacy = fs.readFileSync(
      path.join(__dirname, "../fixtures/recording-lock-v0.4.3.py"),
      "utf8",
    );
    write(relative, legacy);
    const manifest = readManifest(cwd);
    manifest.files[relative] = hashContent(legacy);
    writeManifest(cwd, manifest);
    write(".trellis/research/decision.md", "existing project rule\n");
    const codexHook = read(".codex/hooks/session-start.py");

    await init({ antigravity: true, yes: true });

    expect(read(relative)).toContain(
      'lock_name: str = "session-recording.lock"',
    );
    expect(readManifest(cwd).files[relative]).toBe(hashContent(read(relative)));
    const payload = {
      cwd,
      workspacePaths: [cwd],
      conversationId: "incremental-setup",
    };
    expect(JSON.parse(invoke(payload)).injectSteps).toHaveLength(1);
    const transcriptPath = path.join(temporary, "incremental.jsonl");
    fs.writeFileSync(transcriptPath, '{"type":"CHECKPOINT","step_index":1}\n');
    const compact = JSON.parse(
      invoke({ ...payload, transcriptPath, hookEventName: "PreInvocation" }),
    );
    expect(compact.injectSteps[0].systemMessage.systemMessage).toContain(
      "This invocation follows compact.",
    );
    expect(read(".codex/hooks/session-start.py")).toBe(codexHook);
    expect(read(".trellis/research/decision.md")).toBe(
      "existing project rule\n",
    );
  });

  it.each(["edited", "untracked"])(
    "reports an %s lock dependency before installing Antigravity",
    async (state) => {
      await init({ codex: true, user: "AGY Test", yes: true });
      const relative = ".trellis/scripts/common/recording_lock.py";
      const custom = read(relative) + "\n# local change\n";
      write(relative, custom);
      if (state === "untracked") {
        const ownership = readManifest(cwd);
        ownership.files = Object.fromEntries(
          Object.entries(ownership.files).filter(([file]) => file !== relative),
        );
        writeManifest(cwd, ownership);
      }
      const manifest = read(".trellis/.mini-trellis-manifest.json");
      const userHooks = JSON.stringify({
        lint: { Stop: [{ command: "./lint.sh" }] },
      });
      write(config, userHooks);

      await expect(init({ antigravity: true, yes: true })).rejects.toThrow(
        relative,
      );

      expect(read(relative)).toBe(custom);
      expect(read(config)).toBe(userHooks);
      expect(read(".trellis/.mini-trellis-manifest.json")).toBe(manifest);
      expect(exists(hook)).toBe(false);
    },
  );

  it("restores a missing lock dependency when adding Antigravity", async () => {
    await init({ codex: true, user: "AGY Test", yes: true });
    fs.unlinkSync(path.join(cwd, ".trellis/scripts/common/recording_lock.py"));

    await init({ antigravity: true, yes: true });

    expect(
      JSON.parse(invoke({ cwd, workspacePaths: [cwd] })).injectSteps,
    ).toHaveLength(1);
  });

  it.each([false, true])(
    "rejects a lock dependency redirected outside the project before installing hooks (force=%s)",
    async (force) => {
      await init({ codex: true, user: "AGY Test", yes: true });
      const relative = ".trellis/scripts/common/recording_lock.py";
      let outside = path.join(temporary, "outside-lock.py");
      const original = read(relative);
      if (process.platform === "win32") {
        // A junction exercises the same escape without requiring symlink privileges.
        const common = path.join(cwd, ".trellis/scripts/common");
        const target = path.join(temporary, "outside-common");
        fs.renameSync(common, target);
        fs.symlinkSync(target, common, "junction");
        outside = path.join(target, "recording_lock.py");
      } else {
        fs.writeFileSync(outside, original);
        fs.unlinkSync(path.join(cwd, relative));
        fs.symlinkSync(outside, path.join(cwd, relative));
      }

      await expect(
        init({ antigravity: true, yes: true, force }),
      ).rejects.toThrow(relative);

      expect(fs.readFileSync(outside, "utf8")).toBe(original);
      expect(exists(hook)).toBe(false);
      expect(exists(config)).toBe(false);
    },
  );

  it.each([true, false])(
    "upgrades a legacy registration and preserves enabled=%s and custom command",
    async (enabled) => {
      await install();
      const legacy = JSON.parse(read(config));
      const entry = legacy[group];
      delete entry.PreInvocation;
      entry.enabled = enabled;
      entry.SessionStart[0].command = entry.SessionStart[0].command.replace(
        /^.*? -X /,
        'timeout 30s "/opt/custom python/bin/python" -X ',
      );
      entry.SessionStart[0].timeout = 27;
      legacy.other = { Stop: [{ command: "./cleanup" }] };
      write(config, JSON.stringify(legacy));
      fs.unlinkSync(path.join(cwd, hook));
      expect(getConfiguredPlatforms(cwd).has("antigravity")).toBe(true);
      expect(buildDoctorReport(cwd).checks).toContainEqual(
        expect.objectContaining({
          name: "antigravity-config",
          level: "warn",
          detail: expect.stringContaining("refresh --antigravity"),
        }),
      );
      expect(runRefresh({ cwd, antigravity: true }).ok).toBe(true);
      expect(JSON.parse(read(config))).toEqual({
        ...legacy,
        [group]: { ...entry, PreInvocation: entry.SessionStart },
      });
      write(config, JSON.stringify(legacy));
    await uninstallFixture();
      expect(JSON.parse(read(config))).toEqual({ other: legacy.other });
    },
  );

  it("keeps an unrecognized PreInvocation or extra handler intact", async () => {
    await install();
    const installed = JSON.parse(read(config));
    for (const handlers of [
      [{ command: "./mine" }],
      [{ command: "echo -X utf8 ./hooks/mini-trellis/session-start.py" }],
      [{ command: "/usr/bin/env python3 -X utf8 ./hooks/user.py" }],
      [
        {
          command: "uv run bash -X utf8 ./hooks/mini-trellis/session-start.py",
        },
      ],
      [
        {
          command:
            "uv run --unknown-flag python3 -X utf8 ./hooks/mini-trellis/session-start.py",
        },
      ],
      [{ command: "uv run python3 -X utf8 ./hooks/user.py" }],
      [{ ...installed[group].SessionStart[0], userSetting: true }],
      [...installed[group].SessionStart, { command: "./mine" }],
    ]) {
      installed[group].PreInvocation = handlers;
      const content = JSON.stringify(installed);
      write(config, content);
      expect(runRefresh({ cwd }).ok).toBe(false);
      expect(buildDoctorReport(cwd).checks).toContainEqual(
        expect.objectContaining({ name: "antigravity-config", level: "error" }),
      );
      expect(read(config)).toBe(content);
    }
  });

  it("refreshes the native AGY task once when resuming without SessionStart", async () => {
    await install();
    const payload = { workspacePaths: [cwd], conversationId: "agy-first" };
    const pre = () =>
      JSON.parse(invoke({ ...payload, hookEventName: "PreInvocation" }));
    expect(invoke(payload)).not.toContain("<current-task>");
    vi.stubEnv("ANTIGRAVITY_CONVERSATION_ID", payload.conversationId);
    const { id } = createTask(
      {
        title: "sample",
        goal: "Review",
        scope: "docs",
        completion: ["checked"],
        references: ["guide.md"],
        steps: ["Read"],
        checks: ["marker-42"],
        watch: ["1=guide.md"],
      },
      cwd,
    );
    expect(projectStatus(cwd)).toMatchObject({
      host: "antigravity",
      current: { source: ".trellis/tasks/sample.md" },
    });
    expect(pre().injectSteps[0].systemMessage.systemMessage).toContain(
      "marker-42",
    );
    expect(pre()).toEqual({});
    expect(
      invoke(
        { ...payload, conversationId: "other" },
        { ANTIGRAVITY_CONVERSATION_ID: "" },
      ),
    ).not.toContain("marker-42");
    expect(invoke({ ...payload, conversationId: "other" })).not.toContain(
      "marker-42",
    );
    runTaskAction({ action: "pause", id }, cwd);
    expect(pre().injectSteps[0].systemMessage.systemMessage).toContain(
      "STOP: task paused",
    );
    expect(pre()).toEqual({});
    runTaskAction({ action: "resume", id }, cwd);
    runTaskAction({ action: "step-start", id, step: 1 }, cwd);
    write("guide.md", "v1");
    runTaskAction(
      { action: "step-complete", id, step: 1, passed: true, result: "ok" },
      cwd,
    );
    expect(pre().injectSteps[0].systemMessage.systemMessage).toContain(
      "Final verification",
    );
    write("guide.md", "v2");
    expect(pre().injectSteps[0].systemMessage.systemMessage).toContain(
      "Step status: recheck",
    );
    runTaskAction({ action: "unselect", id }, cwd);
    expect(pre().injectSteps[0].systemMessage.systemMessage).toContain(
      "No current task",
    );
    expect(pre()).toEqual({});
    expect(projectStatus(cwd).current).toBeNull();
  }, 30000);

  it("skips Node for unchanged AGY tasks without missing equal-size edits or prompt changes", async () => {
    await install();
    vi.stubEnv("ANTIGRAVITY_CONVERSATION_ID", "cache");
    const { id } = createTask(
      {
        title: "cached",
        goal: "Review",
        scope: "docs",
        references: ["doc.md"],
        steps: ["Read"],
        checks: ["marker-a"],
        completion: ["checked"],
      },
      cwd,
    );
    const calls = path.join(temporary, "calls.txt");
    const probe = path.join(temporary, "count.cjs");
    fs.writeFileSync(
      probe,
      `require("node:fs").appendFileSync(${JSON.stringify(calls)}, "x")`,
    );
    const payload = { workspacePaths: [cwd], conversationId: "cache" };
    const env = { NODE_OPTIONS: `--require="${probe.replaceAll("\\", "/")}"` };
    const pre = () =>
      invoke({ ...payload, hookEventName: "PreInvocation" }, env);
    expect(invoke(payload, env)).toContain("marker-a");
    expect(JSON.parse(pre())).toEqual({});
    expect(JSON.parse(pre())).toEqual({});
    expect(fs.readFileSync(calls, "utf8")).toBe("x");
    const original = `.trellis/tasks/${id}.md`;
    const stat = fs.statSync(path.join(cwd, original));
    write(original, read(original).replace("marker-a", "marker-b"));
    fs.utimesSync(path.join(cwd, original), stat.atime, stat.mtime);
    expect(pre()).toContain("marker-b");
    expect(JSON.parse(pre())).toEqual({});
    expect(fs.readFileSync(calls, "utf8")).toBe("xx");
    vi.stubEnv("MINI_TRELLIS_PROMPT", "compact");
    expect(pre()).toContain("marker-b");
    expect(JSON.parse(pre())).toEqual({});
    expect(fs.readFileSync(calls, "utf8")).toBe("xxx");
    fs.unlinkSync(path.join(cwd, original));
    expect(pre()).toContain("STOP");
  }, 30000);

  it("keeps AGY step checks session-local and prefers a selection to the explicit fallback", async () => {
    await install();
    const create = (title: string) =>
      createTask(
        {
          title,
          goal: "Verify",
          scope: "docs",
          references: ["README.md"],
          steps: ["Read"],
          completion: ["Verified"],
          checks: ["Check " + title],
        },
        cwd,
      );
    const fallback = create("fallback");
    vi.stubEnv(
      "MINI_TRELLIS_TASK_FILE",
      path.join(cwd, ".trellis/tasks/fallback.md"),
    );
    vi.stubEnv("ANTIGRAVITY_CONVERSATION_ID", "one");
    const { id } = create("bound");
    const payload = { workspacePaths: [cwd], conversationId: "one" };
    expect(invoke(payload)).toContain("Check bound");
    expect(projectStatus(cwd).current?.source).toBe(".trellis/tasks/bound.md");
    expect(buildDoctorReport(cwd).checks).toContainEqual(
      expect.objectContaining({ name: "task-binding", detail: "bound" }),
    );
    expect(buildDoctorReport(cwd).checks).toContainEqual(
      expect.objectContaining({
        name: "task-session",
        level: "ok",
        detail: "antigravity",
      }),
    );
    runTaskAction({ action: "step-start", id, step: 1 }, cwd);
    vi.stubEnv("ANTIGRAVITY_CONVERSATION_ID", "two");
    expect(buildDoctorReport(cwd).checks).toContainEqual(
      expect.objectContaining({
        name: "task-binding",
        detail: "explicit-file",
      }),
    );
    expect(projectStatus(cwd).current?.source).toBe(
      ".trellis/tasks/fallback.md",
    );
    runTaskAction({ action: "step-pause", id, step: 1 }, cwd);
    runTaskAction({ action: "step-resume", id, step: 1 }, cwd);
    runTaskAction({ action: "step-start", id, step: 1 }, cwd);
    vi.stubEnv("ANTIGRAVITY_CONVERSATION_ID", "one");
    const result = {
      action: "step-complete",
      id,
      step: 1,
      passed: true,
      result: "verified",
    } as const;
    expect(() => runTaskAction(result, cwd)).toThrow(/changed/);
    vi.stubEnv("ANTIGRAVITY_CONVERSATION_ID", "two");
    runTaskAction(result, cwd);
    runTaskAction({ action: "complete", id, result: "done" }, cwd);
    vi.stubEnv("ANTIGRAVITY_CONVERSATION_ID", "one");
    const pre = () =>
      JSON.parse(invoke({ ...payload, hookEventName: "PreInvocation" }));
    expect(pre().injectSteps[0].systemMessage.systemMessage).toContain(
      "No current task",
    );
    expect(pre()).toEqual({});
    runTaskAction({ action: "unselect", id }, cwd);
    expect(pre().injectSteps[0].systemMessage.systemMessage).toContain(
      "Check fallback",
    );
    expect(projectStatus(cwd).current?.progress?.title).toBe(fallback.title);
    expect(pre()).toEqual({});
  }, 30000);

  it("isolates native AGY plans, handles missing originals and preserves compact checkpoints", async () => {
    await install();
    vi.stubEnv("ANTIGRAVITY_CONVERSATION_ID", "plan-a");
    const id = ".trellis/work/plan.md";
    write(id, "# Plan\n## Current state\nRead only signal");
    runTaskAction({ action: "select", id }, cwd);
    const transcriptPath = path.join(temporary, "native.jsonl");
    const payload = {
      workspacePaths: [cwd],
      conversationId: "plan-a",
      transcriptPath,
    };
    const pre = () =>
      JSON.parse(invoke({ ...payload, hookEventName: "PreInvocation" }));
    expect(invoke(payload)).toContain("Read only signal");
    expect(pre()).toEqual({});
    fs.writeFileSync(transcriptPath, '{"type":"CHECKPOINT","step_index":4}\n');
    const compact = pre().injectSteps[0].systemMessage.systemMessage;
    expect(compact).toContain("Read only signal");
    expect(compact).toContain("follows compact");
    expect(pre()).toEqual({});
    write(id, "# Plan\n## Current state\nChanged signal");
    const update = pre().injectSteps[0].systemMessage.systemMessage;
    expect(update).toContain("Changed signal");
    expect(update).not.toContain("follows compact");
    expect(pre()).toEqual({});
    fs.unlinkSync(path.join(cwd, id));
    expect(pre().injectSteps[0].systemMessage.systemMessage).toContain("STOP");
    vi.stubEnv("ANTIGRAVITY_CONVERSATION_ID", "plan-b");
    expect(projectStatus(cwd).current).toBeNull();
    vi.stubEnv("CODEX_THREAD_ID", "outer");
    expect(() => runTaskAction({ action: "select", id }, cwd)).toThrow(
      /unambiguous/,
    );
  }, 30000);

  it("dedupes startup and delivers one handoff per new tail checkpoint across partial writes and rotation", async () => {
    await install();
    write(
      ".trellis/tasks/compact-recovery.md",
      renderTask({
        version: 1,
        id: "compact-recovery",
        title: "Recover the selected task",
        status: "paused",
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
        ],
        history: "Old task history must not enter compact context.",
        createdAt: "2026-11-20T00:00:00.000Z",
        updatedAt: "2026-11-20T00:00:00.000Z",
      }),
    );
    vi.stubEnv(
      "MINI_TRELLIS_TASK_FILE",
      path.join(cwd, ".trellis/tasks/compact-recovery.md"),
    );
    write(".trellis/index.md", "- .trellis/research/contract.md — " + "k".repeat(1200));
    const currentTask = `<current-task>\n${taskStartupContext(cwd)}\n</current-task>`;
    const transcriptPath = path.join(temporary, "transcript.jsonl");
    const payload = {
      workspacePaths: [cwd],
      conversationId: "agy-main",
      transcriptPath,
    };
    const pre = () =>
      JSON.parse(invoke({ ...payload, hookEventName: "PreInvocation" }));
    const record = (type: string, step_index: number) =>
      JSON.stringify({ type, step_index, content: "private transcript text" });
    const initial = record("USER_INPUT", 0) + "\n";
    fs.writeFileSync(transcriptPath, initial);
    expect(JSON.parse(invoke(payload)).injectSteps).toHaveLength(1);
    expect(JSON.parse(invoke(payload))).toEqual({});
    expect(JSON.parse(read(runtime)).last_status).toBe("deduped");
    write(".trellis/.developer", "name=updated\n");
    expect(JSON.parse(invoke(payload)).injectSteps).toHaveLength(1);
    const before = read(runtime);
    expect(pre()).toEqual({});
    fs.appendFileSync(
      transcriptPath,
      record("PLANNER_RESPONSE", 1) + "\n" + record("CHECKPOINT", 2),
    );
    expect(pre()).toEqual({});
    expect(read(runtime)).toBe(before);
    const context = ".trellis/.runtime/context/antigravity";
    const stateFile = path.join(
      context,
      fs.readdirSync(path.join(cwd, context))[0],
    );
    expect(JSON.parse(read(stateFile))).toEqual({
      source: "startup",
      task_hash: expect.any(String),
      task_input: expect.any(String),
      content_hash: expect.any(String),
    });
    fs.appendFileSync(transcriptPath, "\n" + record("USER_INPUT", 3) + "\n");
    function expectHandoff() {
      const result = pre();
      expect(result.injectSteps).toHaveLength(1);
      const message = result.injectSteps[0].systemMessage.systemMessage;
      expect(message).toContain("This invocation follows compact.");
      expect(message).toContain(
        "mini-trellis mem docs <query> --path <path>",
      );
      expect(message).toContain(currentTask);
      expect(message).toContain("STOP: task paused");
      expect(message).toContain("inspection only");
      expect(message).toContain(
        "Compaction does not reload skills, task history, journal, spec, research, or conversation history. " +
          "Do not run `mem recall`, `mem search`, or `mem read` unless a specific fact is missing. Reuse the summary and current task. " +
          "Only if a specific fact is missing, read its current file or use `mini-trellis mem docs <query> --path <path>`. " +
          "For missing dialogue evidence use `mini-trellis mem search <keyword>` and targeted context. " +
          "Compaction alone does not require another lookup or record.",
      );
      expect(message).not.toContain("Old task history");
      expect(message).not.toContain("private transcript text");
      expect(message.length).toBeLessThanOrEqual(4000);
      for (const tag of ["session-context", "current-state", "current-task", "guidelines", "ready"]) {
        expect(message.match(new RegExp(`<${tag}>`, "g"))).toHaveLength(1);
        expect(message.match(new RegExp(`</${tag}>`, "g"))).toHaveLength(1);
      }
      expect(message.endsWith("</ready>")).toBe(true);
      expect(message).toContain("/mini-trellis-remember");
      expect(JSON.parse(read(runtime)).last_source).toBe("compact");
      const status = read(runtime);
      expect(pre()).toEqual({});
      expect(read(runtime)).toBe(status);
    }
    expectHandoff();
    fs.writeFileSync(transcriptPath, record("CHECKPOINT", 5) + "\n");
    expectHandoff();
    fs.writeFileSync(transcriptPath, record("CHECKPOINT", 5) + "\r\n");
    expect(pre()).toEqual({});
    fs.renameSync(transcriptPath, transcriptPath + ".previous");
    fs.writeFileSync(transcriptPath, record("CHECKPOINT", 2) + "\n");
    expect(pre()).toEqual({});
    expect(JSON.parse(read(stateFile))).toEqual({
      source: "compact",
      task_hash: expect.any(String),
      task_input: expect.any(String),
      content_hash: expect.any(String),
      last_checkpoint_step: 5,
      last_checkpoint_hash: hashContent(record("CHECKPOINT", 5)).slice(0, 16),
    });
    invoke(payload);
    expect(pre()).toEqual({});
    const revised = JSON.stringify({
      type: "CHECKPOINT",
      step_index: 5,
      content: "revised summary",
    });
    fs.writeFileSync(transcriptPath, revised + "\n");
    expectHandoff();
    expect(JSON.parse(read(stateFile)).last_checkpoint_hash).toBe(
      hashContent(revised).slice(0, 16),
    );
  });

  it.each([
    "uv run python",
    "uv run --quiet --python 3.12 python3",
    "/opt/bin/uv run --no-project -- python3",
    "uv run -p3.9 python3",
    "uv --quiet run python3",
    '"C:\\Program Files\\uv\\uv.exe" run python3',
    '"/opt/custom python/bin/launcher"',
  ])(
    "preserves legacy %s launcher when hooks.json contains another group",
    async (launcher) => {
      await install();
      const entry = {
        enabled: false,
        SessionStart: [
          {
            type: "command",
            command: `${launcher} -X utf8 ./hooks/mini-trellis/session-start.py`,
            timeout: 15,
          },
        ],
      };
      const other = { Stop: [{ command: "./user.sh" }] };
      const legacyHooks = { [group]: entry, user: other };
      const manifestPath = ".trellis/.mini-trellis-manifest.json";
      const manifest = JSON.parse(read(manifestPath));
      delete manifest.antigravityCommandHash;
      manifest.files = Object.fromEntries(
        Object.entries(manifest.files).filter(([file]) => file !== config),
      );
      write(manifestPath, JSON.stringify(manifest));
      write(config, JSON.stringify(legacyHooks, null, 2) + "\n");

      expect(buildDoctorReport(cwd).checks).toContainEqual(
        expect.objectContaining({
          name: "antigravity-config",
          level: "warn",
          detail: expect.stringContaining("refresh --antigravity"),
        }),
      );
      expect(runRefresh({ cwd, antigravity: true }).ok).toBe(true);
      expect(JSON.parse(read(config))).toEqual({
        [group]: { ...entry, PreInvocation: entry.SessionStart },
        user: other,
      });
      expect(readManifest(cwd).antigravityCommandHash).toBe(
        hashContent(entry.SessionStart[0].command),
      );
      expect(buildDoctorReport(cwd).checks).toContainEqual(
        expect.objectContaining({
          name: "antigravity-config",
          level: "warn",
          detail: expect.stringContaining(
            "PreInvocation are registered (disabled)",
          ),
        }),
      );
    await uninstallFixture();
      expect(JSON.parse(read(config))).toEqual({ user: other });
    },
  );

  it("keeps a legacy custom launcher without ownership evidence intact", async () => {
    await install();
    const hooks = JSON.parse(read(config));
    delete hooks[group].PreInvocation;
    hooks[group].SessionStart[0].command =
      '"/opt/custom python/bin/launcher" -X utf8 ./hooks/mini-trellis/session-start.py';
    const content = JSON.stringify(hooks);
    write(config, content);
    const manifest = readManifest(cwd);
    delete manifest.antigravityCommandHash;
    manifest.files = Object.fromEntries(
      Object.entries(manifest.files).filter(
        ([file]) => file !== config && file !== hook,
      ),
    );
    writeManifest(cwd, manifest);

    expect(runRefresh({ cwd, antigravity: true }).ok).toBe(false);
    expect(read(config)).toBe(content);
    await expect(uninstall({ yes: true })).rejects.toThrow(config);
    expect(read(config)).toBe(content);
  });

  it("rejects non-Python multi-token legacy commands even when the hook script is in the manifest", async () => {
    await install();
    const hooks = JSON.parse(read(config));
    delete hooks[group].PreInvocation;
    hooks[group].SessionStart[0].command =
      "echo user-message -X utf8 ./hooks/mini-trellis/session-start.py";
    const content = JSON.stringify(hooks);
    write(config, content);
    const manifest = readManifest(cwd);
    delete manifest.antigravityCommandHash;
    writeManifest(cwd, manifest);

    expect(runRefresh({ cwd, antigravity: true }).ok).toBe(false);
    expect(read(config)).toBe(content);
    await expect(uninstall({ yes: true })).rejects.toThrow(config);
    expect(read(config)).toBe(content);
  });

  it("blocks multi-platform incremental init and --skip-existing before writing when lock dependency conflicts", async () => {
    await init({ cursor: true, user: "AGY Test", yes: true });
    const relative = ".trellis/scripts/common/recording_lock.py";
    const legacy = fs.readFileSync(
      path.join(__dirname, "../fixtures/recording-lock-v0.4.3.py"),
      "utf8",
    );
    write(relative, legacy);
    const manifest = readManifest(cwd);
    manifest.files[relative] = hashContent(legacy);
    writeManifest(cwd, manifest);

    // --skip-existing must not silently overwrite an outdated managed dependency.
    await expect(
      init({ antigravity: true, skipExisting: true, yes: true }),
    ).rejects.toThrow(/--skip-existing/);
    expect(read(relative)).toBe(legacy);
    expect(exists(config)).toBe(false);

    // Local edits must abort multi-platform init before earlier platforms (e.g. Codex) write files.
    write(relative, legacy + "\n# local edit\n");
    await expect(
      init({ codex: true, antigravity: true, yes: true }),
    ).rejects.toThrow(relative);
    expect(exists(".codex/hooks/session-start.py")).toBe(false);
    expect(exists(config)).toBe(false);

    // Refresh must still offer interactive overwrite confirmation rather than throwing in pre-flight.
    const plan = buildRefreshPlan(cwd, ["antigravity"]);
    expect(plan.items).toContainEqual(
      expect.objectContaining({
        path: relative,
        action: "conflict",
        canOverwrite: true,
      }),
    );
  });

  it("returns unknown Antigravity hook events immediately without waiting on a held hook lock", async () => {
    await install();
    const command = JSON.parse(read(config))[group].PreInvocation[0].command;
    const release = await holdRecordingLock(command, "antigravity-hook.lock");
    try {
      const result = spawnSync(command, {
        shell: true,
        cwd: path.join(cwd, ".agents"),
        input: JSON.stringify({
          workspacePaths: [cwd],
          conversationId: "unknown-event",
          hookEventName: "PostToolUse",
        }),
        encoding: "utf8",
        timeout: 2500,
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({});
      expect(exists(runtime)).toBe(false);
    } finally {
      await release();
    }
  });

  it("returns ordinary PreInvocation without waiting for a held hook lock", async () => {
    await install();
    const transcriptPath = path.join(temporary, "ordinary.jsonl");
    fs.writeFileSync(transcriptPath, '{"type":"USER_INPUT","step_index":0}\n');
    const payload = {
      workspacePaths: [cwd],
      conversationId: "ordinary",
      transcriptPath,
      hookEventName: "PreInvocation",
    };
    const command = JSON.parse(read(config))[group].PreInvocation[0].command;
    const release = await holdRecordingLock(command, "antigravity-hook.lock");
    try {
      const result = spawnSync(command, {
        shell: true,
        cwd: path.join(cwd, ".agents"),
        input: JSON.stringify(payload),
        encoding: "utf8",
        timeout: 2500,
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({});
      expect(exists(runtime)).toBe(false);
      expect(exists(".trellis/.runtime/context/antigravity")).toBe(false);
    } finally {
      await release();
    }
  });

  it("delivers a multi-block checkpoint once across concurrent invocations while journal lock is held", async () => {
    await install();
    const transcriptPath = path.join(temporary, "large.jsonl");
    const payload = {
      workspacePaths: [cwd],
      conversationId: "concurrent",
      transcriptPath,
      hookEventName: "PreInvocation",
    };
    const checkpoint = JSON.stringify({
      type: "CHECKPOINT",
      content: "摘要".repeat(25000),
    });
    const user = JSON.stringify({
      type: "USER_INPUT",
      content: "continue ".repeat(10000),
    });
    const partial = JSON.stringify({
      type: "PLANNER_RESPONSE",
      content: "x".repeat(70000),
    });
    fs.writeFileSync(
      transcriptPath,
      [checkpoint, user, "{bad json", partial].join("\n"),
    );
    const command = JSON.parse(read(config))[group].PreInvocation[0].command;
    const release = await holdRecordingLock(command, "session-recording.lock");
    let outputs: string[];
    try {
      const settled = await Promise.allSettled(
        Array.from(
          { length: 4 },
          () =>
            new Promise<string>((resolve, reject) => {
              const child = exec(
                command,
                { cwd: path.join(cwd, ".agents"), timeout: 10000 },
                (error, stdout) => {
                  if (error) reject(error);
                  else resolve(stdout);
                },
              );
              child.stdin?.end(JSON.stringify(payload));
            }),
        ),
      );
      const failure = settled.find(
        (item): item is PromiseRejectedResult => item.status === "rejected",
      );
      if (failure) throw failure.reason;
      outputs = settled.map(
        (item) => (item as PromiseFulfilledResult<string>).value,
      );
    } finally {
      await release();
    }
    const results = outputs.map((output) => JSON.parse(output));
    expect(results.filter((r) => r.injectSteps)).toHaveLength(1);
    expect(results.filter((r) => !r.injectSteps)).toEqual([{}, {}, {}]);
    const stateDir = path.join(cwd, ".trellis/.runtime/context/antigravity");
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(stateDir, fs.readdirSync(stateDir)[0]),
          "utf8",
        ),
      ),
    ).toEqual({

      source: "compact",
      content_hash: expect.any(String),
      last_checkpoint_step: null,
      last_checkpoint_hash: hashContent(checkpoint).slice(0, 16),
    });
    fs.appendFileSync(transcriptPath, "\n");
    expect(JSON.parse(invoke(payload))).toEqual({});
  });

  it("leaves a resumed checkpoint pending through SessionStart until the next invocation", async () => {
    await install();
    const transcriptPath = path.join(temporary, "resumed.jsonl");
    fs.writeFileSync(transcriptPath, '{"type":"CHECKPOINT","step_index":8}\n');
    const payload = {
      workspacePaths: [cwd],
      conversationId: "resumed",
      transcriptPath,
    };
    const startup = JSON.parse(invoke(payload)).injectSteps[0].systemMessage
      .systemMessage;
    expect(startup).not.toContain("follows compact");
    fs.appendFileSync(
      transcriptPath,
      '{"type":"USER_INPUT","content":"continue"}\n',
    );
    const pre = () =>
      JSON.parse(invoke({ ...payload, hookEventName: "PreInvocation" }));
    expect(pre().injectSteps[0].systemMessage.systemMessage).toContain(
      "This invocation follows compact.",
    );
    expect(pre()).toEqual({});
  });

  it.each([
    { before: 40, after: 40 },
    { before: 40, after: 80 },
    { before: 695, after: 735 },
  ])(
    "detects a same-inode rewrite from $before to $after bytes",
    async ({ before, after }) => {
      await install();
      const transcriptPath = path.join(temporary, "rewritten.jsonl");
      const input = '{"type":"USER_INPUT","step_index":1}'.padEnd(39) + "\n";
      const checkpoint =
        '{"type":"CHECKPOINT","step_index":2}'.padEnd(39) + "\n";
      const retained =
        before === 695
          ? JSON.stringify({ type: "USER_INPUT", content: "x".repeat(620) }) +
            "\n"
          : "";
      const original = input + retained;
      const rewritten = checkpoint + retained + (after > before ? input : "");
      expect(Buffer.byteLength(original)).toBe(before);
      expect(Buffer.byteLength(rewritten)).toBe(after);
      fs.writeFileSync(transcriptPath, original);
      const inode = fs.statSync(transcriptPath).ino;
      const payload = {
        workspacePaths: [cwd],
        conversationId: "rewrite",
        transcriptPath,
      };
      invoke(payload);
      const pre = () =>
        JSON.parse(invoke({ ...payload, hookEventName: "PreInvocation" }));
      expect(pre()).toEqual({});
      fs.writeFileSync(transcriptPath, rewritten);
      expect(fs.statSync(transcriptPath).ino).toBe(inode);
      expect(pre().injectSteps?.[0].systemMessage.systemMessage).toContain(
        "This invocation follows compact.",
      );
      expect(pre()).toEqual({});
    },
  );

  it.each([false, true])(
    "skips a cold checkpoint followed by a tool-only planner response (intervening user input: %s)",
    async (withUserInput) => {
      await install();
      const transcriptPath = path.join(temporary, "cold.jsonl");
      fs.writeFileSync(
        transcriptPath,
        [
          { type: "CHECKPOINT", step_index: 4 },
          ...(withUserInput
            ? [{ type: "USER_INPUT", content: "continue" }]
            : []),
          { type: "PLANNER_RESPONSE", tool_calls: [{ name: "run_command" }] },
        ]
          .map((row) => JSON.stringify(row))
          .join("\n") + "\n",
      );
      const payload = {
        workspacePaths: [cwd],
        conversation_id: "cold",
        hookEventName: "PreInvocation",
        transcriptPath,
      };
      expect(JSON.parse(invoke(payload))).toEqual({});
      expect(exists(runtime)).toBe(false);
      fs.appendFileSync(
        transcriptPath,
        '{"type":"CHECKPOINT","step_index":6}\n',
      );
      expect(invoke(payload)).toContain(
        "This invocation follows compact.",
      );
    },
  );

  it("shares skills and owns only its named hook across init, refresh and uninstall", async () => {
    await init({ codex: true, user: "AGY Test", yes: true });
    const shared = read(skill);
    const userHooks = { lint: { Stop: [{ command: "./lint.sh" }] } };
    write(config, "\uFEFF" + JSON.stringify(userHooks));
    write(".agent/skills/custom/SKILL.md", "legacy user skill\n");
    expect([...getConfiguredPlatforms(cwd)]).toEqual(["codex"]);
    expect(runRefresh({ cwd, dryRun: true }).platforms).toEqual(["codex"]);

    await install();
    expect(read(skill)).toBe(shared);
    const installed = JSON.parse(read(config));
    expect(installed.lint).toEqual(userHooks.lint);
    expect(installed[group].SessionStart).toHaveLength(1);
    expect(installed[group].PreInvocation).toEqual(installed[group].SessionStart);
    expect(
      exists(
        ".agents/skills/mini-trellis-session-insight/references/organize-history.md",
      ),
    ).toBe(true);
    expect(buildDoctorReport(cwd).checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "antigravity-config", level: "ok" }),
        expect.objectContaining({
          name: "antigravity-runtime",
          level: "unknown",
        }),
      ]),
    );
    installed[group].enabled = false;
    const disabled = JSON.stringify(installed);
    write(config, disabled);
    write(".trellis/research/decision.md", "keep this project rule");
    fs.unlinkSync(path.join(cwd, hook));
    expect(getConfiguredPlatforms(cwd).has("antigravity")).toBe(true);
    expect(runRefresh({ cwd }).ok).toBe(true);
    expect(exists(hook)).toBe(true);
    expect(read(config)).toBe(disabled);
    expect(read(".trellis/research/decision.md")).toBe(
      "keep this project rule",
    );
    expect(buildDoctorReport(cwd).checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "antigravity-config", level: "warn" }),
      ]),
    );

    await uninstallFixture();
    expect(JSON.parse(read(config))).toEqual(userHooks);
    expect(exists(hook)).toBe(false);
    expect(read(".agent/skills/custom/SKILL.md")).toBe("legacy user skill\n");
  });

  it("maps both startup payloads to the owning project and returns native context", async () => {
    await install();
    const subdir = path.join(cwd, "src");
    const other = path.join(temporary, "other");
    fs.mkdirSync(subdir);
    fs.mkdirSync(path.join(other, ".trellis"), { recursive: true });
    write(".trellis/.developer", "name=专属项目\n");
    const payloads = [
      { conversationId: "legacy", workspacePaths: [subdir] },
      {
        conversationId: "current",
        workspacePaths: [other, cwd],
        cwd: subdir,
        hookEventName: "SessionStart",
      },
    ];
    for (const payload of payloads) {
      const found = JSON.parse(invoke(payload, { CLAUDE_PROJECT_DIR: other }));
      expect(found).toEqual({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: expect.stringContaining("Developer: 专属项目"),
            },
          },
        ],
      });
      expect(found.injectSteps[0].systemMessage.systemMessage).toContain(
        "/mini-trellis-remember",
      );
    }
    expect(JSON.parse(read(runtime))).toMatchObject({
      platform: "antigravity",
      last_status: "ok",
      last_source: "startup",
    });
    expect(fs.existsSync(path.join(other, ".trellis/.runtime"))).toBe(false);
  });

  it("uses native conversation identity and keeps inherited Claude settings isolated", async () => {
    await install();
    const envFile = path.join(temporary, "claude.env");
    const originalEnv = "export TRELLIS_CONTEXT_ID=outer-session\n";
    fs.writeFileSync(envFile, originalEnv);
    const env = {
      ANTIGRAVITY_CONVERSATION_ID: "from-shell",
      CLAUDE_CODE_SESSION_ID: "outer-claude",
      CODEX_THREAD_ID: "outer-codex",
      TRELLIS_CONTEXT_ID: "inherited",
      CLAUDE_ENV_FILE: envFile,
    };
    const workspace = { workspacePaths: [cwd], session_id: "outer-session" };
    expect(JSON.parse(invoke(workspace, env)).injectSteps).toHaveLength(1);
    expect(
      JSON.parse(invoke({ ...workspace, conversationId: "from-shell" }, env)),
    ).toEqual({});
    expect(JSON.parse(read(runtime))).toMatchObject({
      platform: "antigravity",
      last_status: "deduped",
      last_output_chars: 0,
      last_source: "startup",
    });
    expect(
      JSON.parse(invoke({ ...workspace, conversation_id: " from-shell " }, env)),
    ).toEqual({});
    expect(
      JSON.parse(invoke({ ...workspace, conversationId: "other" }, env)).injectSteps,
    ).toHaveLength(1);
    expect(
      fs.readdirSync(path.join(cwd, ".trellis/.runtime/context/antigravity")),
    ).toHaveLength(2);
    expect(fs.readFileSync(envFile, "utf8")).toBe(originalEnv);
  });

  it("prefers ANTIGRAVITY_CONVERSATION_ID over inherited outer host IDs in active_task.py", async () => {
    await install();
    const command = JSON.parse(read(config))[group].SessionStart[0]
      .command as string;
    const pythonCmd = command.slice(
      0,
      command.indexOf(" -X utf8 ./hooks/mini-trellis/session-start.py"),
    );
    const script = [
      "import sys",
      "from pathlib import Path",
      "sys.path.insert(0, str(Path(sys.argv[1]) / '.trellis' / 'scripts'))",
      "from common.active_task import resolve_context_key",
      "print(resolve_context_key())",
    ].join("\n");
    const scriptFile = path.join(temporary, "check_context_key.py");
    fs.writeFileSync(scriptFile, script);
    const resolveWith = (extraEnv: NodeJS.ProcessEnv): string => {
      const result = spawnSync(`${pythonCmd} -X utf8 "${scriptFile}" "${cwd}"`, {
        shell: true,
        encoding: "utf8",
        env: {
          ...process.env,
          TRELLIS_CONTEXT_ID: "",
          DSH_SESSION_ID: "",
          ZCODE_SESSION_ID: "",
          CLAUDE_CODE_SESSION_ID: "outer-claude",
          CODEX_THREAD_ID: "outer-codex",
          ANTIGRAVITY_CONVERSATION_ID: "agy-inner",
          ...extraEnv,
        },
      });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    expect(resolveWith({})).toBe("antigravity_agy-inner");
    expect(resolveWith({ DSH_SESSION_ID: "dsh-inner" })).toBe("dsh_dsh-inner");
    expect(resolveWith({ ZCODE_SESSION_ID: "zcode-inner" })).toBe("zcode_zcode-inner");
  });

  it("dedupes by transcript and fails open without native identity", async () => {
    await install();
    const env = {
      ANTIGRAVITY_CONVERSATION_ID: "",
      TRELLIS_CONTEXT_ID: "outer-session",
      CLAUDE_CODE_SESSION_ID: "outer-claude",
      CODEX_THREAD_ID: "outer-codex",
    };
    const workspace = { workspacePaths: [cwd], session_id: "outer-session" };
    for (const name of ["first", "second"]) {
      const transcriptPath = path.join(temporary, name + ".jsonl");
      fs.writeFileSync(transcriptPath, "");
      const payload = { ...workspace, transcriptPath };
      expect(JSON.parse(invoke(payload, env)).injectSteps).toHaveLength(1);
      expect(JSON.parse(invoke(payload, env))).toEqual({});
    }
    expect(JSON.parse(invoke(workspace, env)).injectSteps).toHaveLength(1);
    expect(JSON.parse(invoke(workspace, env)).injectSteps).toHaveLength(1);
    expect(
      fs.readdirSync(path.join(cwd, ".trellis/.runtime/context/antigravity")),
    ).toHaveLength(2);
  });

  it("does not leak outer TRELLIS_CONTEXT_ID into Antigravity config loading", async () => {
    await install();
    write(
      ".trellis/config.yaml",
      "packages:\n  pkg-a:\n    path: packages/a\n  pkg-b:\n    path: packages/b\ndefault_package: pkg-b\nspec_scope: active_task\n",
    );
    write(
      ".trellis/tasks/outer-task/task.json",
      JSON.stringify({ package: "pkg-a" }),
    );
    write(
      ".trellis/.runtime/sessions/outer-session.json",
      JSON.stringify({ current_task: ".trellis/tasks/outer-task" }),
    );
    const command = JSON.parse(read(config))[group].SessionStart[0]
      .command as string;
    const pythonCmd = command.slice(
      0,
      command.indexOf(" -X utf8 ./hooks/mini-trellis/session-start.py"),
    );
    const probe = [
      "import importlib.util, json, sys",
      "from pathlib import Path",
      "hook_file = Path(sys.argv[1]) / '.agents' / 'hooks' / 'mini-trellis' / 'session-start.py'",
      "spec = importlib.util.spec_from_file_location('ss', hook_file)",
      "mod = importlib.util.module_from_spec(spec)",
      "spec.loader.exec_module(mod)",
      "res = mod._load_trellis_config(Path(sys.argv[1]) / '.trellis', {'conversationId': 'agy-clean'}, platform='antigravity')",
      "print(json.dumps({'task_pkg': res[3], 'default_pkg': res[4]}))",
    ].join("\n");
    const probeFile = path.join(temporary, "probe_config.py");
    fs.writeFileSync(probeFile, probe);
    const res = spawnSync(`${pythonCmd} -X utf8 "${probeFile}" "${cwd}"`, {
      shell: true,
      encoding: "utf8",
      env: { ...process.env, TRELLIS_CONTEXT_ID: "outer-session" },
    });
    expect(res.status, res.stderr).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({ task_pkg: null, default_pkg: "pkg-b" });
  });

  it("handles a runtime directory created concurrently on first startup", async () => {
    await install();
    const command = JSON.parse(read(config))[group].SessionStart[0].command as string;
    const pythonCmd = command.slice(0, command.indexOf(" -X utf8 "));
    const probe = path.join(temporary, "first_start.py");
    // Model the extended path Windows can return when the missing parent
    // appears between the two lookups inside Path.resolve().
    fs.writeFileSync(probe, String.raw`
from pathlib import Path
import sys
sys.path.insert(0, '.trellis/scripts')
from common.recording_lock import recording_lock

class StartupPath(type(Path())):
    def resolve(self, *args, **kwargs):
        if self.name == "antigravity-hook.lock" and not self.parent.exists():
            self.parent.mkdir()
            return Path("\\\\?\\" + str(self))
        return super().resolve(*args, **kwargs)

with recording_lock(StartupPath.cwd(), lock_name="antigravity-hook.lock"):
    assert Path(".trellis/.runtime/antigravity-hook.lock").is_file()
`);
    const result = spawnSync(`${pythonCmd} -X utf8 "${probe}"`, {
      shell: true,
      cwd,
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
  });

  it("serializes concurrent Antigravity startup invocations so context delivers once", async () => {
    await install();
    const command = JSON.parse(read(config))[group].SessionStart[0]
      .command as string;
    const payload = JSON.stringify({
      workspacePaths: [cwd],
      conversationId: "concurrent-agy",
      hookEventName: "SessionStart",
    });
    const runAsync = () =>
      new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
        const child = spawn(command, {
          shell: true,
          cwd: path.join(cwd, ".agents"),
          env: { ...process.env },
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => {
          stdout += String(chunk);
        });
        child.stderr.on("data", (chunk) => {
          stderr += String(chunk);
        });
        child.on("close", (status) => resolve({ status, stdout, stderr }));
        child.stdin.end(payload);
      });
    const results = await Promise.all([runAsync(), runAsync(), runAsync()]);
    for (const r of results) {
      expect(r.status, r.stderr).toBe(0);
    }
    const parsed = results.map((r) => JSON.parse(r.stdout) as { injectSteps?: unknown[] });
    expect(parsed.filter((p) => Array.isArray(p.injectSteps))).toHaveLength(1);
    expect(parsed.filter((p) => Object.keys(p).length === 0)).toHaveLength(2);
  });

  it("skips ambiguous workspaces and an independent nested Git repository", async () => {
    await install();
    const nested = path.join(cwd, "independent");
    fs.mkdirSync(nested);
    execFileSync("git", ["init", "-q"], { cwd: nested });
    for (const payload of [
      { workspacePaths: [cwd, nested] },
      { workspacePaths: [cwd], cwd: nested },
      { workspacePaths: [cwd], cwd: temporary },
      { workspacePaths: ["relative"] },
    ]) {
      expect(JSON.parse(invoke(payload))).toEqual({});
    }
    expect(exists(runtime)).toBe(false);
    expect(exists("independent/.trellis")).toBe(false);
  });

  it("keeps malformed files, conflicting groups, and legacy duplicate skills intact", async () => {
    for (const content of [
      "{",
      "[]",
      JSON.stringify({ [group]: { SessionStart: [{ command: "./user.sh" }] } }),
    ]) {
      write(config, content);
      await expect(install()).rejects.toThrow(/\.agents\/hooks\.json/);
      expect(runRefresh({ cwd, antigravity: true }).ok).toBe(false);
      expect(read(config)).toBe(content);
      expect(exists(".trellis")).toBe(false);
    }
    write(config, "{}");
    const legacy = skill.replace(".agents/", ".agent/");
    write(legacy, "existing customization");
    await expect(install()).rejects.toThrow(/duplicate Antigravity skill/);
    expect(read(legacy)).toBe("existing customization");
    expect(exists(skill)).toBe(false);
  });

  it("migrates matching legacy Trellis files and keeps edited workflows", async () => {
    const start = ".agent/workflows/start.md";
    const finish = ".agent/workflows/finish-work.md";
    const oldSkill = ".agent/skills/trellis-update-spec/SKILL.md";
    write(start, "original workflow\r\n");
    write(finish, "customized workflow\n");
    write(oldSkill, "original skill\n");
    write(".agent/hooks.json", "{}\n");
    write(".trellis/research/decision.md", "keep this decision\n");
    write(
      ".trellis/.template-hashes.json",
      JSON.stringify({
        __version: 2,
        hashes: {
          [start]: hashContent("original workflow\n"),
          [finish]: hashContent("original workflow\n"),
          [oldSkill]: hashContent("original skill\n"),
        },
      }),
    );
    const plan = buildMigratePlan(cwd);
    expect(plan.reconfigure).toEqual(["antigravity"]);
    expect(plan.deletions).toEqual(expect.arrayContaining([start, oldSkill]));
    expect(plan.deletions).not.toContain(finish);
    await migrate({ dryRun: true });
    expect(exists(start)).toBe(true);
    expect(exists(hook)).toBe(false);
    await migrate({ yes: true });
    expect(exists(start)).toBe(false);
    expect(exists(oldSkill)).toBe(false);
    expect(read(finish)).toBe("customized workflow\n");
    expect(read(".agent/hooks.json")).toBe("{}\n");
    expect(read(".trellis/research/decision.md")).toBe("keep this decision\n");
    expect(read("AGENTS.md")).toContain("mini-trellis");
    expect(buildDoctorReport(cwd).ok).toBe(true);
  });
});
