import { spawnSync } from "node:child_process";

// Resolve the actual interpreter, including installations exposed only by py -3.
// A missing prerequisite is an error, not a reason to silently skip integration tests.
export function findTestPython(): string {
  const candidates =
    process.platform === "win32"
      ? [["python"], ["python3"], ["py", "-3"]]
      : [["python3"], ["python"]];
  const failures: string[] = [];
  for (const [command, ...prefix] of candidates) {
    const probe = spawnSync(
      command,
      [
        ...prefix,
        "-c",
        "import sys; print(sys.executable); sys.exit(0 if sys.version_info >= (3, 9) else 1)",
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    if (!probe.error && probe.status === 0 && probe.stdout.trim()) {
      return probe.stdout.trim();
    }
    failures.push(
      `${command}: ${probe.error?.message ?? (probe.stderr.trim() || `exit ${probe.status}`)}`,
    );
  }
  throw new Error(
    `Python >= 3.9 is required for integration tests. ${failures.join("; ")}`,
  );
}
