import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

let root: string;
const scripts = fileURLToPath(new URL("../../scripts/", import.meta.url));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mini-local-release-"));
  fs.mkdirSync(path.join(root, "packages/cli/scripts"), { recursive: true });
  fs.mkdirSync(path.join(root, "packages/core"));
  fs.copyFileSync(
    path.join(scripts, "release-preflight.js"),
    path.join(root, "packages/cli/scripts/release-preflight.js"),
  );
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function run(version: string, command: string) {
  for (const pkg of ["cli", "core"]) {
    fs.writeFileSync(
      path.join(root, "packages", pkg, "package.json"),
      JSON.stringify({ name: pkg, type: "module", version }),
    );
  }
  return spawnSync(
    process.execPath,
    ["packages/cli/scripts/release-preflight.js", command],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 5000,
      env: {
        ...process.env,
        GITHUB_REF: "",
        GITHUB_REF_NAME: "",
        GITHUB_OUTPUT: "",
      },
    },
  );
}

it("keeps local builds out of npm channels", () => {
  for (const command of ["npm-tag", "publish-plan", "verify-npm"]) {
    const r = run("0.5.0-local", command);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/local build/i);
    expect(r.stdout).not.toContain("latest");
  }
  expect(run("0.5.0-local.1", "npm-tag").status).toBe(1);
  expect(run("0.5.0-local", "check-versions").status).toBe(0);
});

it("prevents automatic removal of the local suffix before a release", () => {
  run("0.5.0-local", "check-versions");
  for (const script of ["bump-versions.js", "release.js"]) {
    const copy = path.join(root, "packages/cli/scripts", script);
    fs.copyFileSync(path.join(scripts, script), copy);
    const r = spawnSync(process.execPath, [copy, "patch"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, GITHUB_REF: "", GITHUB_REF_NAME: "" },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/local build/i);
    for (const pkg of ["cli", "core"]) {
      expect(
        JSON.parse(
          fs.readFileSync(
            path.join(root, "packages", pkg, "package.json"),
            "utf8",
          ),
        ).version,
      ).toBe("0.5.0-local");
    }
  }
});

it.each([
  ["0.5.0", "latest"],
  ["0.5.0-rc.1", "rc"],
  ["0.5.0-beta.1", "beta"],
  ["0.5.0-alpha.1", "alpha"],
])("preserves the channel for %s", (version, channel) => {
  expect(run(version, "npm-tag").stdout.trim()).toBe(channel);
});
