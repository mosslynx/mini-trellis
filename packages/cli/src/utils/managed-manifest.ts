import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";

const MANIFEST_PATH = ".trellis/.mini-trellis-manifest.json";
const MANIFEST_VERSION = 1;

export type MiniTrellisProfile = "t3-discussion";

export interface MiniTrellisManifest {
  version: number;
  profile?: MiniTrellisProfile;
  antigravityCommandHash?: string;
  taskFormats?: string[];
  files: Record<string, string>;
}

export function hashContent(content: string): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

export function hashFile(filePath: string): string | null {
  try {
    return hashContent(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export type ManifestReadResult =
  | { status: "missing" }
  | { status: "ok"; manifest: MiniTrellisManifest }
  | { status: "corrupt"; detail: string };

export function inspectManifest(cwd: string): ManifestReadResult {
  const filePath = path.join(cwd, MANIFEST_PATH);
  if (!fs.existsSync(filePath)) return { status: "missing" };
  try {
    const parsed = JSON.parse(
      fs.readFileSync(filePath, "utf8"),
    ) as Partial<MiniTrellisManifest>;
    if (
      parsed.version !== MANIFEST_VERSION ||
      !parsed.files ||
      typeof parsed.files !== "object" ||
      Array.isArray(parsed.files)
    ) {
      return {
        status: "corrupt",
        detail: `${MANIFEST_PATH} has an invalid schema or unsupported version`,
      };
    }
    if (parsed.profile !== undefined && parsed.profile !== "t3-discussion") {
      return {
        status: "corrupt",
        detail: `${MANIFEST_PATH} has an unknown profile "${String(parsed.profile)}"`,
      };
    }
    for (const [key, value] of Object.entries(parsed.files)) {
      if (typeof value !== "string" || value.length === 0) {
        return {
          status: "corrupt",
          detail: `${MANIFEST_PATH} has an invalid file hash for "${key}"`,
        };
      }
    }
    return {
      status: "ok",
      manifest: {
        version: MANIFEST_VERSION,
        ...(parsed.profile === "t3-discussion"
          ? { profile: parsed.profile }
          : {}),
        files: { ...parsed.files },
        ...(Array.isArray(parsed.taskFormats)
          ? {
              taskFormats: parsed.taskFormats.filter(
                (x): x is string => typeof x === "string",
              ),
            }
          : {}),
        ...(typeof parsed.antigravityCommandHash === "string"
          ? { antigravityCommandHash: parsed.antigravityCommandHash }
          : {}),
      },
    };
  } catch (error) {
    return {
      status: "corrupt",
      detail: `${MANIFEST_PATH} is unreadable or invalid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}

export function readManifest(cwd: string): MiniTrellisManifest {
  const result = inspectManifest(cwd);
  return result.status === "ok"
    ? result.manifest
    : { version: MANIFEST_VERSION, files: {} };
}

export function isT3DiscussionProfile(cwd: string): boolean {
  const result = inspectManifest(cwd);
  return result.status === "ok" && result.manifest.profile === "t3-discussion";
}

export function writeManifest(
  cwd: string,
  manifest: MiniTrellisManifest,
): void {
  const filePath = path.join(cwd, MANIFEST_PATH);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileAtomic(filePath, `${JSON.stringify(manifest, null, 2)}\n`);
}

export function updateManifestForTemplates(
  cwd: string,
  templates: Map<string, string>,
  removedPaths: readonly string[] = [],
  existingManifest?: MiniTrellisManifest,
): MiniTrellisManifest {
  const manifest: MiniTrellisManifest = existingManifest
    ? { ...existingManifest, files: { ...existingManifest.files } }
    : readManifest(cwd);
  for (const relative of removedPaths) {
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete manifest.files[relative];
  }
  for (const [relative, content] of templates) {
    const actual = hashFile(path.join(cwd, ...relative.split("/")));
    if (actual === hashContent(content)) manifest.files[relative] = actual;
  }
  const readers = [
    [".trellis/scripts/task-record.cjs", "task-v1"],
    [".trellis/scripts/task_record.py", "markdown-plan"],
  ];
  if (readers.every(([file]) => templates.has(file))) {
    manifest.taskFormats = readers
      .filter(
        ([file]) =>
          hashFile(path.join(cwd, file)) ===
          hashContent(templates.get(file) ?? ""),
      )
      .map(([, format]) => format);
  }
  writeManifest(cwd, manifest);
  return manifest;
}

export { MANIFEST_PATH };
