import chalk from "chalk";
import { Command } from "commander";
import { init } from "../commands/init.js";
import { migrate } from "../commands/migrate.js";
import { upgrade } from "../commands/upgrade.js";
import { uninstall } from "../commands/uninstall.js";
import { runMem } from "../commands/mem.js";
import { runDoctor } from "../commands/doctor.js";
import { refresh } from "../commands/refresh.js";
import { createTask, runTaskAction, adoptTask } from "../commands/task.js";
import { readFileSync } from "node:fs";
import { PACKAGE_NAME, VERSION } from "../constants/version.js";
import { getConfiguredPlatforms } from "../configurators/index.js";
import { AI_TOOLS } from "../types/ai-tools.js";

export { VERSION, PACKAGE_NAME };

const program = new Command();

program
  .name("mini-trellis")
  .description(
    "mini-trellis — project knowledge, task progress, and cross-session memory",
  )
  .version(VERSION, "-v, --version", "output the version number");

program
  .command("init")
  .description("Initialize mini-trellis in the current project")
  .option("--claude", "Include Claude Code commands")
  .option("--opencode", "Include OpenCode commands")
  .option(
    "--opencode-version <1|2>",
    "Choose the OpenCode plugin protocol (new projects default to V2; existing assets are preserved)",
  )
  .option("--codex", "Include Codex skills")
  .option("--pi", "Include Pi Agent extension assets")
  .option("--omp", "Include Oh My Pi extension, prompts and skills")
  .option("--dsh", "Include DeepSeek Harness skills")
  .option("--cursor", "Include Cursor skills and local sessionStart")
  .option(
    "--antigravity",
    "Include Google Antigravity skills and project SessionStart",
  )
  .option(
    "--kiro",
    "Include Kiro CLI V3 / IDE skills and project SessionStart hook",
  )
  .option(
    "--zcode",
    "Include Z.ai ZCode skills and project SessionStart (requires hook trust)",
  )
  .option(
    "--codebuddy",
    "Include CodeBuddy CLI / IDE commands, skills and SessionStart",
  )
  .option("-y, --yes", "Skip prompts and use defaults")
  .option(
    "-u, --user <name>",
    "Initialize developer identity with specified name",
  )
  .option("-f, --force", "Overwrite existing files without asking")
  .option("-s, --skip-existing", "Skip existing files without asking")
  .action(async (options: Record<string, unknown>) => {
    try {
      await init(options);
    } catch (error) {
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

program
  .command("migrate")
  .option(
    "--opencode-version <1|2>",
    "Choose the OpenCode protocol when migrating OpenCode assets",
  )
  .description(
    "Switch a project set up by Trellis over to mini-trellis (removes the Trellis instruction surface and converges .trellis/tasks/ into research topics)",
  )
  .option(
    "-y, --yes",
    "Skip both prompts; task files are archived to <topic>/legacy/",
  )
  .option(
    "--dry-run",
    "List what would change, including the task convergence, without changing anything",
  )
  .action(async (options: Record<string, unknown>) => {
    try {
      await migrate({
        yes: options.yes as boolean,
        dryRun: options.dryRun as boolean,
        opencodeVersion: options.opencodeVersion as string | undefined,
      });
    } catch (error) {
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

program
  .command("upgrade")
  .description(
    "Upgrade the global CLI and refresh the current initialized project",
  )
  .option(
    "--tag <tag>",
    "npm dist-tag or version to install (default follows current channel: latest, beta, or rc)",
  )
  .option(
    "--dry-run",
    "Preview the upgrade and project refresh without making changes",
  )
  .action(async (options: Record<string, unknown>) => {
    try {
      await upgrade({
        tag: options.tag as string | undefined,
        dryRun: options.dryRun as boolean,
      });
    } catch (error) {
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

program
  .command("uninstall")
  .description(
    "Remove mini-trellis platform files and .trellis/ from this project",
  )
  .option("-y, --yes", "Skip confirmation prompt")
  .option("--dry-run", "List what would be removed without changing anything")
  .action(async (options: Record<string, unknown>) => {
    try {
      await uninstall({
        yes: options.yes as boolean,
        dryRun: options.dryRun as boolean,
      });
    } catch (error) {
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

program
  .command("mem")
  .description(
    "Recall project documents and AI conversation history (run 'mini-trellis mem help' for subcommands)",
  )
  .allowUnknownOption(true)
  .helpOption(false)
  .argument(
    "[args...]",
    "subcommand and arguments (recall|read|list|search|context|extract|projects|help)",
  )
  .action((args: string[] = []) => {
    try {
      runMem(args);
    } catch (error) {
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

const task = program
  .command("task")
  .description("Create and continue a multi-step project task");

task
  .command("create")
  .description("Create a task record and make it the current task")
  .requiredOption("--title <text>", "Task title")
  .requiredOption("--goal <text>", "Task goal")
  .requiredOption("--scope <text>", "Files or areas the task may change")
  .option("--reference <path>", "Reference file; repeat for multiple files", (value: string, previous: string[] = []) => [...previous, value], [])
  .option("--done <condition>", "Completion condition; repeat for multiple conditions", (value: string, previous: string[] = []) => [...previous, value], [])
  .option("--step <title>", "Task step; repeat for each ordered step", (value: string, previous: string[] = []) => [...previous, value], [])
  .option("--check <text>", "Check for the corresponding --step; repeat in the same order", (value: string, previous: string[] = []) => [...previous, value], [])
  .option("--inspect-only", "Create the task without permission to change implementation")
  .option("--implement", "Record implementation permission already given by the user")
  .action((options: Record<string, unknown>) => {
    try {
      const record = createTask({
        title: options.title as string,
        goal: options.goal as string,
        scope: options.scope as string,
        references: options.reference as string[],
        completion: options.done as string[],
        steps: options.step as string[],
        checks: options.check as string[],
        inspectOnly: options.inspectOnly as boolean,
        implement: options.implement as boolean,
      });
      console.log(`Created .trellis/tasks/${record.id}.md and selected it as the current task.`);
    } catch (error) {
      console.error(chalk.red("Error:"), error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  });

task.command("list").description("List task records").action(() => {
  try {
    console.log(runTaskAction({ action: "list" }));
  } catch (error) {
    console.error(chalk.red("Error:"), error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
});

task.command("context [id]").description("Show only the current task state needed to continue").action((id?: string) => {
  try {
    console.log(runTaskAction({ action: "context", id }));
  } catch (error) {
    console.error(chalk.red("Error:"), error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
});

task.command("show <id>").description("Read the current task record on demand")
  .option("--history", "Include previous requirements and check attempts")
  .action((id: string, options: {history?: boolean}) => {
  try {
    console.log(runTaskAction({ action: "show", id, history: options.history }));
  } catch (error) {
    console.error(chalk.red("Error:"), error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
});

task.command("select <id>").description("Select the unfinished task to restore by default").action((id: string) => {
  try {
    console.log(runTaskAction({ action: "select", id }));
  } catch (error) {
    console.error(chalk.red("Error:"), error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
});

task.command("pause <id>").description("Pause a task without changing its implementation permission").action((id: string) => {
  try {
    console.log(runTaskAction({ action: "pause", id }));
  } catch (error) {
    console.error(chalk.red("Error:"), error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
});

task.command("resume <id>").description("Resume a paused task").action((id: string) => {
  try {
    console.log(runTaskAction({ action: "resume", id }));
  } catch (error) {
    console.error(chalk.red("Error:"), error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
});

task.command("permission <id> <level>")
  .description("Set implementation permission to inspect-only or implement")
  .action((id: string, level: string) => {
    try {
      if (level !== "inspect-only" && level !== "implement") {
        throw new Error("Permission must be inspect-only or implement.");
      }
      console.log(runTaskAction({ action: "set-permission", id, permission: level === "implement" ? "implement" : "inspect_only" }));
    } catch (error) {
      console.error(chalk.red("Error:"), error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  });

task.command("step-start <id> <number>").description("Mark the selected task step in progress").action((id: string, number: string) => {
  try {
    console.log(runTaskAction({ action: "step-start", id, step: Number(number) }));
  } catch (error) {
    console.error(chalk.red("Error:"), error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
});

for (const [name, actionName] of [["step-complete", "step-complete"], ["step-fail", "step-fail"]] as const) {
  task.command(`${name} <id> <number>`)
    .description(name === "step-complete" ? "Record a passing check and complete a step" : "Record a failed check without completing a step")
    .requiredOption("--result <text>", "Actual check result")
    .option("--passed", "Confirm that the recorded check passed")
    .action((id: string, number: string, options: Record<string, unknown>) => {
      try {
        if (actionName === "step-complete" && options.passed !== true) {
          throw new Error("Pass --passed only after the check succeeds; otherwise record step-fail.");
        }
        const action = actionName === "step-complete"
          ? { action: actionName, id, step: Number(number), result: options.result as string, passed: true as const }
          : { action: actionName, id, step: Number(number), result: options.result as string };
        console.log(runTaskAction(action));
      } catch (error) {
        console.error(chalk.red("Error:"), error instanceof Error ? error.message : error);
        process.exitCode = 1;
      }
    });
}

for (const action of ["step-pause", "step-resume"] as const) {
  task.command(`${action} <id> <number>`).action((id: string, number: string) => {
    try { console.log(runTaskAction({action, id, step: Number(number)})); }
    catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
  });
}

task.command("adopt <id>")
  .description("Adopt a prepared task Markdown after updating affected business documents; pause implementation")
  .requiredOption("--from <file>", "Prepared replacement task Markdown")
  .requiredOption("--reason <text>", "Decision explicitly adopted by the user")
  .requiredOption("--affected <numbers>", "Affected steps in the replacement, comma-separated")
  .action((id: string, options: {from: string; reason: string; affected: string}) => {
    try { console.log(adoptTask(id, readFileSync(options.from, "utf8"), options.reason, options.affected.split(",").map(Number))); }
    catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
  });

task.command("complete <id>").description("Complete a task after every step has a passing check")
  .requiredOption("--result <text>", "Actual verification of the task completion conditions")
  .action((id: string, options: {result: string}) => {
  try {
    console.log(runTaskAction({ action: "complete", id, result: options.result }));
  } catch (error) {
    console.error(chalk.red("Error:"), error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
});

program
  .command("doctor")
  .description("Check mini-trellis files, managed instructions, and host hooks")
  .option("--json", "Output machine-readable JSON")
  .action((options: Record<string, unknown>) => {
    const report = runDoctor({ json: options.json as boolean });
    if (!report.ok) process.exitCode = 1;
  });

program
  .command("refresh")
  .description("Refresh installed assets; confirm content conflicts with Y/N")
  .option("--claude", "Refresh Claude Code assets")
  .option("--codex", "Refresh Codex assets")
  .option("--opencode", "Refresh OpenCode assets")
  .option(
    "--opencode-version <1|2>",
    "Explicitly switch OpenCode plugin protocol; ordinary refresh preserves it",
  )
  .option("--pi", "Refresh Pi Agent assets")
  .option("--omp", "Refresh Oh My Pi extension, prompts and skills")
  .option("--dsh", "Refresh DeepSeek Harness skills")
  .option("--cursor", "Refresh Cursor skills and local sessionStart")
  .option("--codebuddy", "Refresh CodeBuddy CLI / IDE assets")
  .option("--zcode", "Refresh Z.ai ZCode project assets")
  .option("--kiro", "Refresh Kiro project skills and SessionStart hook")
  .option("--antigravity", "Refresh Google Antigravity project assets")
  .option("--dry-run", "Preview changes without writing files")
  .option("--json", "Output machine-readable JSON")
  .action(async (options: Record<string, unknown>) => {
    const report = await refresh({
      claude: options.claude as boolean,
      codex: options.codex as boolean,
      opencode: options.opencode as boolean,
      pi: options.pi as boolean,
      omp: options.omp as boolean,
      dsh: options.dsh as boolean,
      cursor: options.cursor as boolean,
      codebuddy: options.codebuddy as boolean,
      zcode: options.zcode as boolean,
      kiro: options.kiro as boolean,
      antigravity: options.antigravity as boolean,
      opencodeVersion: options.opencodeVersion as string | undefined,
      dryRun: options.dryRun as boolean,
      json: options.json as boolean,
    });
    if (!report.ok) process.exitCode = 1;
  });

program
  .command("platforms")
  .description(
    "Show which AI platforms are configured (active) in the current project",
  )
  .option("--json", "Output machine-readable JSON")
  .action((options: Record<string, unknown>) => {
    try {
      const cwd = process.cwd();
      const configured = getConfiguredPlatforms(cwd);
      const platforms = [...configured].map((id) => ({
        id,
        displayName: AI_TOOLS[id].name,
        configDir: AI_TOOLS[id].configDir,
      }));

      if (options.json) {
        console.log(JSON.stringify({ platforms }, null, 2));
        return;
      }

      if (platforms.length === 0) {
        console.log(chalk.gray("No platforms configured in this project."));
        return;
      }

      console.log(chalk.bold("Configured platforms:"));
      for (const p of platforms) {
        console.log(`  ${p.displayName} (${p.id}) — ${p.configDir}`);
      }
    } catch (error) {
      console.error(
        chalk.red("Error:"),
        error instanceof Error ? error.message : error,
      );
      if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
        console.error(error instanceof Error ? error.stack : error);
      }
      process.exit(1);
    }
  });

program.parse();
