import fs from "node:fs";

// File links require a privilege on Windows. Directory junctions do not
// exercise the same path checks. Only skip a denied fixture creation.
export function fileSymlink(
  skip: (reason: string) => never,
  target: string,
  link: string,
): void {
  try {
    fs.symlinkSync(target, link, "file");
  } catch (error) {
    if (
      process.platform === "win32" &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    ) {
      skip("Windows denied file symlink creation (EPERM).");
    }
    throw error;
  }
}
