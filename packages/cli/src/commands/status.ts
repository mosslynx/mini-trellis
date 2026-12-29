import {
  checkKnowledge,
  type KnowledgeIssue,
  type KnowledgeReport,
} from "mini-trellis-core/mem";
import { getConfiguredPlatforms } from "../configurators/index.js";
import { readGitHead } from "../configurators/t3-discussion.js";
import { MANIFEST_PATH } from "../utils/managed-manifest.js";
import { ManagedAssetConflict } from "../utils/managed-path-safety.js";
import {
  resolveProjectInstallation,
  resolveSafeProjectRoot,
} from "../utils/managed-paths.js";
import { readHookStatus } from "./doctor.js";
import { reviewSteps, selectedState, taskInventory } from "./task.js";
import { sessionHost } from "./task-plans.js";

type Progress = ReturnType<typeof reviewSteps> & {
  total: number;
  status: string;
  title: string;
};
export interface ProjectStatus {
  host: string | null;
  current: {
    source: string;
    permission: string | null;
    context: string;
    progress?: Progress;
  } | null;
  tasks: {
    active: number;
    paused: number;
    completed: number;
    failedSteps: number;
    pausedSteps: number;
    plans: number;
    legacy?: string;
  };
  activity: { days: number; created: number; completed: number };
  knowledge: KnowledgeReport["counts"] & {
    findings: number;
    brokenLinks: number;
  };
  hosts: { platform: string; lastHook: string; at?: string }[];
  incomplete: boolean;
  warnings: string[];
}

/** A local, read-only summary. No session scans, commits or inferred selections. */
export function projectStatus(cwd: string, now = Date.now()): ProjectStatus {
  const root = resolveSafeProjectRoot(cwd);
  const warnings: string[] = [];
  let selected: ReturnType<typeof selectedState> = null;
  try {
    selected = selectedState(root);
  } catch (error) {
    warnings.push(String(error));
  }
  const counts = { active: 0, paused: 0, completed: 0 };
  const activity = { days: 30, created: 0, completed: 0 };
  function recent(iso: string): boolean {
    const age = now - Date.parse(iso);
    return age >= 0 && age < activity.days * 86400000;
  }
  let progress: Progress | undefined;
  let failedSteps = 0,
    pausedSteps = 0;
  const inventory = taskInventory(root, (task) => {
    counts[task.status]++;
    if (recent(task.createdAt)) activity.created++;
    if (task.status === "completed" && recent(task.updatedAt))
      activity.completed++;
    for (const step of task.steps) {
      if (step.status === "failed") failedSteps++;
      if (step.status === "paused") pausedSteps++;
    }
    if (selected?.source === `.trellis/tasks/${task.id}.md`) {
      progress = {
        title: task.title,
        status: task.status,
        total: task.steps.length,
        ...reviewSteps(task, root),
      };
      if (task.status !== "active") progress.ready = [];
    }
  });
  warnings.push(...inventory.issues);
  const knowledge = checkKnowledge(root);
  warnings.push(...knowledge.warnings.map((w) => w.message));
  const hosts = [...getConfiguredPlatforms(root)].map((platform) => {
    const hook = readHookStatus(root, platform);
    return {
      platform,
      lastHook: hook?.last_status ?? "unknown",
      at: hook?.last_hook_at,
    };
  });
  return {
    host: sessionHost(root) ?? null,
    current: selected
      ? {
          source: selected.source,
          permission: selected.permission ?? null,
          context: selected.context,
          progress,
        }
      : null,
    tasks: {
      ...counts,
      failedSteps,
      pausedSteps,
      plans: inventory.plans,
      legacy: inventory.legacy,
    },
    activity,
    knowledge: {
      ...knowledge.counts,
      findings: knowledge.issues.length,
      brokenLinks: knowledge.issues.filter((i) => i.kind === "broken-link")
        .length,
    },
    hosts,
    incomplete: warnings.length > 0,
    warnings,
  };
}

export interface T3DiscussionStatus {
  profile: "t3-discussion";
  gitHead: { ready: boolean; sha?: string };
  docs: {
    active: number;
    archived: number;
    specs: number;
    reports: number;
  };
  hygiene: {
    findings: number;
    brokenLinks: number;
    oversizedDocs: number;
    deprecatedSpecs: number;
    issues: KnowledgeIssue[];
  };
  incomplete: boolean;
  warnings: string[];
}

export function t3DiscussionStatus(cwd: string): T3DiscussionStatus {
  const root = resolveSafeProjectRoot(cwd);
  const sha = readGitHead(root);
  let active = 0;
  let archived = 0;
  let specs = 0;
  let reports = 0;
  const knowledge = checkKnowledge(root, undefined, {
    hygiene: true,
    onDoc: (doc) => {
      if (doc.archived) {
        archived++;
        return;
      }
      active++;
      if (/^(?:docs|doc)\/specs\//i.test(doc.relPath)) specs++;
      if (/^(?:docs|doc)\/reports\//i.test(doc.relPath)) reports++;
    },
  });
  const warnings = [...new Set(knowledge.warnings.map((w) => w.message))];
  return {
    profile: "t3-discussion",
    gitHead: sha ? { ready: true, sha } : { ready: false },
    docs: {
      active,
      archived,
      specs,
      reports,
    },
    hygiene: {
      findings: knowledge.issues.length,
      brokenLinks: knowledge.issues.filter((i) => i.kind === "broken-link")
        .length,
      oversizedDocs: knowledge.issues.filter((i) => i.kind === "oversized-doc")
        .length,
      deprecatedSpecs: knowledge.issues.filter(
        (i) => i.kind === "deprecated-spec",
      ).length,
      issues: knowledge.issues,
    },
    incomplete: warnings.length > 0 || knowledge.incomplete,
    warnings,
  };
}

export function runStatus(json: boolean, cwd = process.cwd()): void {
  const installation = resolveProjectInstallation(cwd);
  if (installation.kind === "corrupt") {
    throw new ManagedAssetConflict(MANIFEST_PATH, installation.detail);
  }
  if (installation.kind === "t3-discussion") {
    const report = t3DiscussionStatus(installation.root);
    if (json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log("Profile: t3-discussion");
    console.log(
      report.gitHead.ready && report.gitHead.sha
        ? `Git HEAD: ready (${report.gitHead.sha.slice(0, 7)})`
        : "Git HEAD: missing (run mini-trellis init --t3-discussion)",
    );
    console.log(
      `Docs: ${report.docs.active} active (${report.docs.specs} specs, ${report.docs.reports} reports), ${report.docs.archived} archived.`,
    );
    console.log(
      `Hygiene: ${report.hygiene.findings} finding(s) (${report.hygiene.brokenLinks} broken links, ${report.hygiene.oversizedDocs} oversized, ${report.hygiene.deprecatedSpecs} deprecated specs).`,
    );
    if (report.hygiene.findings > 0) {
      console.log("Run mini-trellis mem check for details.");
    }
    if (report.incomplete) {
      console.log("Partial report. " + report.warnings.join("\n"));
    }
    return;
  }

  const report = projectStatus(cwd);
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  const { current, tasks, activity, knowledge, hosts } = report;
  console.log(
    current?.context ?? "No verified task selection for this session.",
  );
  if (current?.progress)
    console.log(
      `Checks passed: ${current.progress.passed}/${current.progress.total}`,
    );
  console.log(
    `Tasks: ${tasks.active} active, ${tasks.paused} paused, ${tasks.completed} completed. ${tasks.plans} plan candidates.`,
  );
  console.log(
    `Steps: ${tasks.failedSteps} failed, ${tasks.pausedSteps} paused.`,
  );
  if (tasks.legacy)
    console.log(`Legacy selection awaiting confirmation: ${tasks.legacy}`);
  console.log(
    `Last ${activity.days} days: ${activity.created} created, ${activity.completed} completed.`,
  );
  console.log(
    `Knowledge: ${knowledge.documents} documents checked, ${knowledge.spec} spec files, ${knowledge.research} research files, ${knowledge.journals} journal files. ${knowledge.findings} findings including ${knowledge.brokenLinks} broken links.`,
  );
  if (knowledge.findings)
    console.log("Run mini-trellis mem check for details.");
  console.log("Configured hosts and last observed hook status:");
  for (const host of hosts)
    console.log(`  ${host.platform}  ${host.lastHook} ${host.at ?? ""}`);
  if (!hosts.length) console.log("  None detected.");
  if (report.incomplete)
    console.log("Partial report. " + report.warnings.join("\n"));
}
