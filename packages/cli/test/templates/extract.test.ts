import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import {
  collectTrellisScriptTemplates,
  copyTrellisDir,
  getTrellisTemplatePath,
} from "../../src/templates/extract.js";
import { findTestPython } from "../helpers/python.js";

it("excludes Python bytecode from installation and refresh after scripts run", async () => {
  const source = path.join(getTrellisTemplatePath(), "scripts/common/paths.py");
  const bytecode = execFileSync(
    findTestPython(),
    [
      "-c",
      "import py_compile, sys; print(py_compile.compile(sys.argv[1], doraise=True))",
      source,
    ],
    { encoding: "utf8", timeout: 10000 },
  ).trim();
  expect(fs.existsSync(bytecode)).toBe(true);

  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "trellis-template-cache-"),
  );
  try {
    await copyTrellisDir("scripts", root);
    expect(
      fs.readFileSync(path.join(root, "common/paths.py"), "utf8"),
    ).toContain("def get_repo_root");
    expect(fs.existsSync(path.join(root, "common/__pycache__"))).toBe(false);
    const templates = collectTrellisScriptTemplates();
    expect(templates.get(".trellis/scripts/common/paths.py")).toContain(
      "def get_repo_root",
    );
    expect(
      [...templates.keys()].some(
        (file) => file.includes("__pycache__") || /\.py[co]$/.test(file),
      ),
    ).toBe(false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
