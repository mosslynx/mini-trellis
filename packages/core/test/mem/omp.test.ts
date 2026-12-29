import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { fakeHome } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require("node:fs") as typeof import("node:fs");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require("node:os") as typeof import("node:os");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require("node:path") as typeof import("node:path");
  return { fakeHome: fs.mkdtempSync(path.join(os.tmpdir(), "omp-history-")) };
});

vi.mock("node:os", async () => {
  const actual = await vi.importActual<typeof import("node:os")>("node:os");
  return { ...actual, homedir: () => fakeHome };
});

const {
  listMemSessions,
  searchMemSessions,
  readMemContext,
  extractMemDialogue,
  recallMem,
  readMemRefs,
} = await import("../../src/mem/index.js");

function writeJsonl(file: string, lines: readonly unknown[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    lines.map((l) => JSON.stringify(l)).join("\n") + "\n",
  );
}

beforeEach(() => {
  fs.rmSync(path.join(fakeHome, ".omp"), { recursive: true, force: true });
  fs.rmSync(path.join(fakeHome, ".pi"), { recursive: true, force: true });
});
afterAll(() => fs.rmSync(fakeHome, { recursive: true, force: true }));

describe("OMP persisted session history", () => {
  it("reads OMP v19 line-1 title slot, line-2 session header, home-relative buckets, and title_change", () => {
    const insideHome = path.join(fakeHome, "worktrees", "game");
    const homeBucket = "-worktrees-game";
    const s1 = path.join(
      fakeHome,
      ".omp",
      "agent",
      "sessions",
      homeBucket,
      "2026-12-28T07-41-58-367Z_01a2bb99-0001.jsonl",
    );
    writeJsonl(s1, [
      {
        type: "title",
        v: 1,
        title: "🌐 ISP: 查询归属",
        updatedAt: "2026-12-28T07:42:56.439Z",
        pad: "   ",
      },
      {
        type: "session",
        version: 3,
        id: "01a2bb99-0001",
        timestamp: "2026-12-28T07:41:58.367Z",
        cwd: insideHome,
      },
      {
        type: "message",
        id: "m1",
        parentId: null,
        timestamp: "2026-12-28T07:42:00.000Z",
        message: {
          role: "user",
          content: [{ type: "text", text: "Check celestial shader pipeline" }],
        },
      },
      {
        type: "message",
        id: "m2",
        parentId: "m1",
        timestamp: "2026-12-28T07:42:10.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "internal" },
            { type: "text", text: "Celestial shader verified cleanly." },
          ],
        },
      },
    ]);

    const s2 = path.join(
      fakeHome,
      ".omp",
      "agent",
      "sessions",
      "-",
      "2026-12-28T08-00-00-000Z_01a2bb99-0002.jsonl",
    );
    writeJsonl(s2, [
      { type: "title", v: 1, title: "", pad: "   " },
      {
        type: "session",
        version: 3,
        id: "01a2bb99-0002",
        timestamp: "2026-12-28T08:00:00.000Z",
        cwd: fakeHome,
        title: "Header fallback title",
      },
      { type: "title_change", id: "t1", parentId: null, title: "Renamed OMP" },
      {
        type: "message",
        id: "m1",
        parentId: "t1",
        timestamp: "2026-12-28T08:01:00.000Z",
        message: { role: "user", content: "Root session note" },
      },
    ]);

    const scoped = listMemSessions({
      filter: { platform: "omp", cwd: insideHome },
    });
    expect(scoped).toMatchObject([
      {
        platform: "omp",
        id: "01a2bb99-0001",
        title: "🌐 ISP: 查询归属",
        cwd: insideHome,
      },
    ]);
    // OMP sessions are isolated from the Pi platform store.
    expect(
      listMemSessions({ filter: { platform: "pi", cwd: insideHome } }),
    ).toEqual([]);

    const global = listMemSessions({ filter: { platform: "omp" } });
    expect(global.map((s) => [s.id, s.title])).toEqual([
      ["01a2bb99-0002", "Renamed OMP"],
      ["01a2bb99-0001", "🌐 ISP: 查询归属"],
    ]);

    const recalled = recallMem({
      cwd: insideHome,
      query: "celestial shader",
      source: "history",
      platform: "omp",
    });
    expect(recalled.hits[0]?.sourceKind).toBe("omp");
    expect(recalled.hits[0]?.sessionId).toBe("01a2bb99-0001");
    const expanded = readMemRefs({
      cwd: insideHome,
      refs: [recalled.hits[0].ref],
    });
    expect(expanded.reads[0]?.text).toContain("Celestial shader verified");
  });

  it("discovers nested <parent-stem>/<Agent>.jsonl task subagents and merges them with includeChildren", () => {
    const project = path.join(fakeHome, "proj-sub");
    const bucket = path.join(fakeHome, ".omp", "agent", "sessions", "-proj-sub");
    const parentStem = "2026-12-28T05-44-21-112Z_01a2bb2d-parent";
    const parentFile = path.join(bucket, `${parentStem}.jsonl`);
    const childFile = path.join(bucket, parentStem, "AudioReview.jsonl");

    writeJsonl(parentFile, [
      { type: "title", v: 1, title: "", pad: " " },
      {
        type: "session",
        version: 3,
        id: "01a2bb2d-parent",
        timestamp: "2026-12-28T05:44:21.112Z",
        cwd: project,
      },
      {
        type: "message",
        id: "p1",
        parentId: null,
        timestamp: "2026-12-28T05:44:25.000Z",
        message: { role: "user", content: "Coordinate audio review" },
      },
    ]);
    writeJsonl(childFile, [
      { type: "title", v: 1, title: "", pad: " " },
      {
        type: "session",
        version: 3,
        id: "01a2bfaa-child",
        timestamp: "2026-12-28T05:45:00.000Z",
        cwd: project,
        parentSession: parentFile,
        forkTrigger: "task",
      },
      {
        type: "message",
        id: "c1",
        parentId: null,
        timestamp: "2026-12-28T05:45:05.000Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Subagent found cue2 stall risk." }],
        },
      },
    ]);

    const listed = listMemSessions({ filter: { platform: "omp", cwd: project } });
    const child = listed.find((s) => s.id === "01a2bfaa-child");
    expect(child?.parent_id).toBe("01a2bb2d-parent");

    const merged = searchMemSessions({
      keyword: "cue2 stall",
      filter: { platform: "omp", cwd: project },
      includeChildren: true,
    });
    expect(merged.matches).toHaveLength(1);
    expect(merged.matches[0]?.session.id).toBe("01a2bb2d-parent");
    expect(merged.matches[0]?.descendantsMerged).toBe(1);

    const ctx = readMemContext({
      sessionId: "01a2bb2d-parent",
      filter: { platform: "omp", cwd: project },
      grep: "cue2 stall",
      includeChildren: true,
    });
    expect(ctx.mergedChildren).toBe(1);
    expect(ctx.turns.find((t) => t.isHit)?.text).toContain("cue2 stall risk");

    const extracted = extractMemDialogue({
      sessionId: "01a2bfaa-child",
      filter: { platform: "omp", cwd: project },
    });
    expect(extracted.turns[0]?.text).toContain("cue2 stall risk");
  });

  it("includes subdir buckets alongside the checkout root bucket and excludes unrelated siblings or nested repos", () => {
    const ws = path.join(fakeHome, "ws");
    const sub = path.join(ws, "sub");
    const nested = path.join(ws, "nested");
    const other = path.join(fakeHome, "ws-other");
    fs.mkdirSync(sub, { recursive: true });
    fs.mkdirSync(path.join(nested, ".git"), { recursive: true });
    fs.mkdirSync(other, { recursive: true });

    const seed = (bucket: string, id: string, cwd: string): void => {
      writeJsonl(
        path.join(
          fakeHome,
          ".omp",
          "agent",
          "sessions",
          bucket,
          `2026-12-28T09-00-00-000Z_${id}.jsonl`,
        ),
        [
          { type: "title", v: 1, title: "", pad: " " },
          {
            type: "session",
            version: 3,
            id,
            timestamp: "2026-12-28T09:00:00.000Z",
            cwd,
          },
          {
            type: "message",
            id: "m1",
            parentId: null,
            timestamp: "2026-12-28T09:00:01.000Z",
            message: { role: "user", content: `note from ${id}` },
          },
        ],
      );
    };

    seed("-ws", "root-sess", ws);
    seed("-ws-sub", "sub-sess", sub);
    seed("-ws-nested", "nested-sess", nested);
    seed("-ws-other", "other-sess", other);

    const listed = listMemSessions({ filter: { platform: "omp", cwd: ws } });
    expect(listed.map((s) => s.id).sort()).toEqual(["root-sess", "sub-sess"]);
  });

  it("resolves nested subagent parent_id by header id and finds sessions in custom .omp/settings.json sessionDir", () => {
    const project = path.join(fakeHome, "custom-omp-proj");
    const customDir = path.join(project, "my-omp-sessions");
    fs.mkdirSync(path.join(project, ".omp"), { recursive: true });
    fs.writeFileSync(
      path.join(project, ".omp", "settings.json"),
      JSON.stringify({ sessionDir: "../my-omp-sessions" }),
    );

    const rootFile = path.join(customDir, "2026-12-28T10-00-00Z_root-id.jsonl");
    const planFile = path.join(customDir, "nested", "Plan.jsonl");
    const leafFile = path.join(customDir, "nested", "Leaf.jsonl");

    writeJsonl(rootFile, [
      { type: "title", v: 1, title: "", pad: " " },
      {
        type: "session",
        version: 3,
        id: "root-id",
        timestamp: "2026-12-28T10:00:00Z",
        cwd: project,
      },
      {
        type: "message",
        id: "r1",
        parentId: null,
        timestamp: "2026-12-28T10:00:01Z",
        message: { role: "user", content: "Start orchestration" },
      },
    ]);
    writeJsonl(planFile, [
      { type: "title", v: 1, title: "", pad: " " },
      {
        type: "session",
        version: 3,
        id: "child",
        timestamp: "2026-12-28T10:01:00Z",
        cwd: project,
        parentSession: rootFile,
        forkTrigger: "task",
      },
      {
        type: "message",
        id: "p1",
        parentId: null,
        timestamp: "2026-12-28T10:01:01Z",
        message: { role: "assistant", content: "Plan step done" },
      },
    ]);
    writeJsonl(leafFile, [
      { type: "title", v: 1, title: "", pad: " " },
      {
        type: "session",
        version: 3,
        id: "leaf",
        timestamp: "2026-12-28T10:02:00Z",
        cwd: project,
        parentSession: planFile,
        forkTrigger: "task",
      },
      {
        type: "message",
        id: "l1",
        parentId: null,
        timestamp: "2026-12-28T10:02:01Z",
        message: { role: "assistant", content: "Leaf verified needle77" },
      },
    ]);

    const listed = listMemSessions({
      filter: { platform: "omp", cwd: project },
    });
    expect(listed.find((s) => s.id === "child")?.parent_id).toBe("root-id");
    expect(listed.find((s) => s.id === "leaf")?.parent_id).toBe("child");

    const ctx = readMemContext({
      sessionId: "root-id",
      filter: { cwd: project },
      grep: "needle77",
      includeChildren: true,
    });
    expect(ctx.session.platform).toBe("omp");
    expect(ctx.mergedChildren).toBe(2);
    expect(ctx.turns.find((t) => t.isHit)?.text).toContain("needle77");
  });

  it("does not fabricate parent_id from a missing parent filename or contaminate another project", () => {
    const projectA = path.join(fakeHome, "proj-a");
    const projectB = path.join(fakeHome, "proj-b");
    fs.mkdirSync(projectA, { recursive: true });
    fs.mkdirSync(projectB, { recursive: true });

    writeJsonl(
      path.join(
        fakeHome,
        ".omp",
        "agent",
        "sessions",
        "-proj-a",
        "2026-12-28T11-00-00Z_root.jsonl",
      ),
      [
        { type: "title", v: 1, title: "", pad: " " },
        {
          type: "session",
          version: 3,
          id: "root",
          timestamp: "2026-12-28T11:00:00Z",
          cwd: projectA,
        },
        {
          type: "message",
          id: "a1",
          parentId: null,
          timestamp: "2026-12-28T11:00:01Z",
          message: { role: "user", content: "Project A private context" },
        },
      ],
    );
    writeJsonl(
      path.join(
        fakeHome,
        ".omp",
        "agent",
        "sessions",
        "-proj-b",
        "2025_root",
        "OrphanChild.jsonl",
      ),
      [
        { type: "title", v: 1, title: "", pad: " " },
        {
          type: "session",
          version: 3,
          id: "orphan-b",
          timestamp: "2026-12-28T11:01:00Z",
          cwd: projectB,
          parentSession: path.join(
            fakeHome,
            ".omp",
            "agent",
            "sessions",
            "-proj-b",
            "2025_root.jsonl",
          ),
          forkTrigger: "task",
        },
        {
          type: "message",
          id: "b1",
          parentId: null,
          timestamp: "2026-12-28T11:01:01Z",
          message: { role: "assistant", content: "SECRET_FROM_PROJECT_B" },
        },
      ],
    );

    const listedB = listMemSessions({
      filter: { platform: "omp", cwd: projectB },
    });
    expect(listedB.find((s) => s.id === "orphan-b")?.parent_id).toBeUndefined();

    const ctxA = readMemContext({
      sessionId: "root",
      filter: { platform: "omp", cwd: projectA },
      includeChildren: true,
    });
    expect(ctxA.mergedChildren).toBe(0);
    expect(JSON.stringify(ctxA)).not.toContain("SECRET_FROM_PROJECT_B");
  });

  it("leaves parent_id undefined when an existing parent file lacks header.id and never merges colliding root IDs across projects", () => {
    const projectA = path.join(fakeHome, "proj-collide-a");
    const projectB = path.join(fakeHome, "proj-collide-b");
    const repoMain = path.join(fakeHome, "shared-repo");
    const repoWt = path.join(fakeHome, "shared-repo-wt");
    fs.mkdirSync(projectA, { recursive: true });
    fs.mkdirSync(projectB, { recursive: true });
    fs.mkdirSync(path.join(repoMain, ".git", "worktrees", "shared-repo-wt"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(repoMain, ".git", "HEAD"),
      "ref: refs/heads/main\n",
    );
    fs.writeFileSync(
      path.join(repoMain, ".git", "worktrees", "shared-repo-wt", "commondir"),
      "../..\n",
    );
    fs.mkdirSync(repoWt, { recursive: true });
    fs.writeFileSync(
      path.join(repoWt, ".git"),
      `gitdir: ${path.join(repoMain, ".git", "worktrees", "shared-repo-wt")}\n`,
    );

    // (a) Existing parent file on disk whose session header omits `id`.
    const idlessParentFile = path.join(
      fakeHome,
      ".omp",
      "agent",
      "sessions",
      "-proj-collide-b",
      "2026-12-28T11-50-00Z_idless-parent.jsonl",
    );
    const idlessChildFile = path.join(
      fakeHome,
      ".omp",
      "agent",
      "sessions",
      "-proj-collide-b",
      "2026-12-28T11-50-00Z_idless-parent",
      "Sub.jsonl",
    );
    writeJsonl(idlessParentFile, [
      { type: "title", v: 1, title: "", pad: " " },
      {
        type: "session",
        version: 3,
        timestamp: "2026-12-28T11:50:00Z",
        cwd: projectB,
      },
      {
        type: "message",
        id: "ip1",
        parentId: null,
        timestamp: "2026-12-28T11:50:01Z",
        message: { role: "user", content: "Parent without header id" },
      },
    ]);
    writeJsonl(idlessChildFile, [
      { type: "title", v: 1, title: "", pad: " " },
      {
        type: "session",
        version: 3,
        id: "idless-child",
        timestamp: "2026-12-28T11:51:00Z",
        cwd: projectB,
        parentSession: idlessParentFile,
        forkTrigger: "task",
      },
      {
        type: "message",
        id: "ic1",
        parentId: null,
        timestamp: "2026-12-28T11:51:01Z",
        message: { role: "assistant", content: "Child of idless parent" },
      },
    ]);

    const listedBIdless = listMemSessions({
      filter: { platform: "omp", cwd: projectB },
    });
    expect(
      listedBIdless.find((s) => s.id === "idless-child")?.parent_id,
    ).toBeUndefined();

    // (b) Both Project A and Project B have session id "root", and Project B
    // has a child whose parentSession points to Project B's root.jsonl.
    const rootAFile = path.join(
      fakeHome,
      ".omp",
      "agent",
      "sessions",
      "-proj-collide-a",
      "2026-12-28T12-00-00Z_root.jsonl",
    );
    const rootBFile = path.join(
      fakeHome,
      ".omp",
      "agent",
      "sessions",
      "-proj-collide-b",
      "2026-12-28T12-00-00Z_root.jsonl",
    );
    const childBFile = path.join(
      fakeHome,
      ".omp",
      "agent",
      "sessions",
      "-proj-collide-b",
      "2026-12-28T12-00-00Z_root",
      "WorkerB.jsonl",
    );
    writeJsonl(rootAFile, [
      { type: "title", v: 1, title: "", pad: " " },
      {
        type: "session",
        version: 3,
        id: "root",
        timestamp: "2026-12-28T12:00:00Z",
        cwd: projectA,
      },
      {
        type: "message",
        id: "ra1",
        parentId: null,
        timestamp: "2026-12-28T12:00:01Z",
        message: { role: "user", content: "Project A root only" },
      },
    ]);
    writeJsonl(rootBFile, [
      { type: "title", v: 1, title: "", pad: " " },
      {
        type: "session",
        version: 3,
        id: "root",
        timestamp: "2026-12-28T12:00:00Z",
        cwd: projectB,
      },
      {
        type: "message",
        id: "rb1",
        parentId: null,
        timestamp: "2026-12-28T12:00:01Z",
        message: { role: "user", content: "Project B root" },
      },
    ]);
    writeJsonl(childBFile, [
      { type: "title", v: 1, title: "", pad: " " },
      {
        type: "session",
        version: 3,
        id: "child-b",
        timestamp: "2026-12-28T12:01:00Z",
        cwd: projectB,
        parentSession: rootBFile,
        forkTrigger: "task",
      },
      {
        type: "message",
        id: "cb1",
        parentId: null,
        timestamp: "2026-12-28T12:01:01Z",
        message: { role: "assistant", content: "COLLIDE_SECRET_FROM_B" },
      },
    ]);

    const ctxA = readMemContext({
      sessionId: "root",
      filter: { platform: "omp", cwd: projectA },
      includeChildren: true,
    });
    expect(ctxA.mergedChildren).toBe(0);
    expect(JSON.stringify(ctxA)).not.toContain("COLLIDE_SECRET_FROM_B");

    const ctxB = readMemContext({
      sessionId: "root",
      filter: { platform: "omp", cwd: projectB },
      includeChildren: true,
    });
    expect(ctxB.mergedChildren).toBe(1);
    expect(JSON.stringify(ctxB)).toContain("COLLIDE_SECRET_FROM_B");

    const globalSearch = searchMemSessions({
      keyword: "COLLIDE_SECRET_FROM_B",
      filter: { platform: "omp" },
      includeChildren: true,
    });
    expect(globalSearch.matches).toHaveLength(1);
    expect(globalSearch.matches[0]?.session.cwd).toBe(projectB);
    expect(globalSearch.matches[0]?.descendantsMerged).toBe(1);

    // Same Git common-dir worktree child MUST still merge into its parent.
    const wtRootFile = path.join(
      fakeHome,
      ".omp",
      "agent",
      "sessions",
      "-shared-repo",
      "2026-12-28T12-10-00Z_wt-root.jsonl",
    );
    const wtChildFile = path.join(
      fakeHome,
      ".omp",
      "agent",
      "sessions",
      "-shared-repo-wt",
      "2026-12-28T12-10-00Z_wt-root",
      "WtSub.jsonl",
    );
    writeJsonl(wtRootFile, [
      { type: "title", v: 1, title: "", pad: " " },
      {
        type: "session",
        version: 3,
        id: "wt-root",
        timestamp: "2026-12-28T12:10:00Z",
        cwd: repoMain,
      },
      {
        type: "message",
        id: "wr1",
        parentId: null,
        timestamp: "2026-12-28T12:10:01Z",
        message: { role: "user", content: "Main checkout root" },
      },
    ]);
    writeJsonl(wtChildFile, [
      { type: "title", v: 1, title: "", pad: " " },
      {
        type: "session",
        version: 3,
        id: "wt-child",
        timestamp: "2026-12-28T12:11:00Z",
        cwd: repoWt,
        parentSession: wtRootFile,
        forkTrigger: "task",
      },
      {
        type: "message",
        id: "wc1",
        parentId: null,
        timestamp: "2026-12-28T12:11:01Z",
        message: { role: "assistant", content: "WORKTREE_SUBAGENT_FINDING" },
      },
    ]);

    const wtCtx = readMemContext({
      sessionId: "wt-root",
      filter: { platform: "omp", cwd: repoMain },
      grep: "WORKTREE_SUBAGENT_FINDING",
      includeChildren: true,
    });
    expect(wtCtx.mergedChildren).toBe(1);
    expect(wtCtx.turns.find((t) => t.isHit)?.text).toContain(
      "WORKTREE_SUBAGENT_FINDING",
    );
  });
});
