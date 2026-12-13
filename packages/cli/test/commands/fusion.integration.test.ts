import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));

it("refreshes a v1 checkout, restores two installed host sessions and leaves all originals in place", () => {
  const cwd = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "fusion-中文 ")),
  );
  const file = (rel: string) => path.join(cwd, rel);
  const read = (rel: string) => fs.readFileSync(file(rel), "utf8");
  function run(session: string, ...args: string[]) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        CODEX_THREAD_ID: session,
        CLAUDE_CODE_SESSION_ID: "",
      },
    });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout;
  }
  function hook(host: string, session_id: string) {
    const result = spawnSync(
      process.platform === "win32" ? "python" : "python3",
      [file("." + host + "/hooks/session-start.py")],
      {
        cwd,
        encoding: "utf8",
        input: JSON.stringify({ cwd, session_id, source: "compact" }),
      },
    );
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout).hookSpecificOutput
      .additionalContext as string;
  }
  try {
    run("", "init", "--codex", "--claude", "-y", "-u", "tester");
    for (const title of ["alpha", "beta"]) {
      run(
        "",
        "task",
        "create",
        "--title",
        title,
        "--goal",
        "same goal",
        "--scope",
        "src",
        "--reference",
        "README.md",
        "--done",
        "done",
        "--step",
        "Verify",
        "--check",
        "run test",
      );
    }
    const legacy = ".trellis/.current-task";
    const plain = ".trellis/work/支付 计划.md";
    fs.mkdirSync(path.dirname(file(plain)), { recursive: true });
    fs.writeFileSync(
      file(plain),
      "# Plan\n## Current state\nWait for approval.\n",
    );
    fs.writeFileSync(file(legacy), "beta\n");
    const files = [
      legacy,
      plain,
      ".trellis/tasks/alpha.md",
      ".trellis/tasks/beta.md",
    ];
    const before = files.map(read);
    fs.unlinkSync(file(".trellis/scripts/task_record.py"));
    fs.unlinkSync(file(".agents/skills/mini-trellis-plan/SKILL.md"));
    const preview = JSON.parse(run("", "refresh", "--dry-run", "--json"));
    expect(preview.tasks).toMatchObject({
      managed: 2,
      plans: 1,
      legacy: "beta",
    });
    expect(fs.existsSync(file(".trellis/scripts/task_record.py"))).toBe(false);
    run("", "refresh", "--json");
    expect(read(".agents/skills/mini-trellis-plan/SKILL.md")).toContain(
      "task find",
    );
    for (const dir of [".claude", ".agents"]) {
      const skill = read(`${dir}/skills/mini-trellis-task/SKILL.md`);
      expect(skill).toContain("--base");
      expect(skill).toContain("step-complete --help");
      expect(skill).toContain("--passed --result");
      expect(skill).toContain("mini-trellis status");
      expect(skill).toContain("现在做到哪了");
      expect(read(`${dir}/skills/mini-trellis-plan/SKILL.md`)).toContain(
        "--depends",
      );
    }
    expect(hook("codex", "c")).not.toContain("<current-task>");
    run("a", "task", "select", "alpha");
    run("b", "task", "select", plain);
    expect(
      JSON.parse(run("a", "task", "find", "same goal")).managed.candidates,
    ).toHaveLength(2);
    expect(run("a", "task", "context", "beta")).toContain("beta.md");
    const recovered = hook("codex", "a");
    expect(recovered).toContain("alpha.md");
    expect(recovered).toContain("Step status: pending");
    expect(recovered).toContain("this turn");
    expect(recovered).toContain("what remains unverified");
    expect(recovered).toContain("plain text only");
    expect(recovered).toContain("Completion:\n- done");
    expect(recovered).toContain("Check: run test");
    expect(recovered.length).toBeLessThanOrEqual(2500);
    expect(hook("codex", "b")).toContain("Wait for approval.");
    expect(hook("claude", "a")).not.toContain("<current-task>");
    run("a", "task", "unselect", "beta");
    const owner = ".trellis/.runtime/task-locks/alpha.lock/owner.json";
    fs.mkdirSync(path.dirname(file(owner)), { recursive: true });
    const writer = JSON.stringify({
      pid: process.pid,
      since: new Date().toISOString(),
    });
    fs.writeFileSync(file(owner), writer);
    const doctor = JSON.parse(run("a", "doctor", "--json"));
    expect(doctor.checks).toContainEqual(
      expect.objectContaining({
        name: "task-lock",
        level: "warn",
        detail: expect.stringContaining(`alpha.lock PID ${process.pid}`),
      }),
    );
    expect(read(owner)).toBe(writer);
    expect(doctor.checks).toContainEqual(
      expect.objectContaining({
        name: "task-permission",
        detail: "inspect_only",
      }),
    );
    expect(run("a", "task", "context")).toContain("alpha.md");
    expect(files.map(read)).toEqual(before);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}, 45000);
