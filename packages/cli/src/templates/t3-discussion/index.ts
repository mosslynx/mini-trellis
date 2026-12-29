/**
 * Templates for the opt-in T3 Discussion Room profile (`--t3-discussion`).
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function readLocalTemplate(filename: string): string {
  return readFileSync(join(__dirname, filename), "utf-8");
}

export const T3_SPEC_SYNC_SKILL_PATH =
  ".agents/skills/mini-trellis-t3-spec-sync/SKILL.md";

export const t3DiscussionAgentsBlock: string =
  readLocalTemplate("agents-block.md");

export const t3DiscussionAgentsStarter: string = `${readLocalTemplate("agents-starter.md").trimEnd()}\n\n${t3DiscussionAgentsBlock.trimEnd()}\n`;

export const t3DiscussionDocsReadme: string =
  readLocalTemplate("docs-readme.md");

export const t3SpecSyncSkillContent: string = readLocalTemplate(
  "t3-spec-sync-skill.md",
);

export function collectT3DiscussionManagedTemplates(): Map<string, string> {
  return new Map([[T3_SPEC_SYNC_SKILL_PATH, t3SpecSyncSkillContent]]);
}
