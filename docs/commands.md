# Commands and skills

Run project commands from the repository root. `mini-trellis --help`, `<command> --help`, and `mini-trellis mem help` show the installed CLI's reference.

## Project commands

| Command | Purpose | Options |
| --- | --- | --- |
| `init` | Create project knowledge directories and agent integration files | `-u, --user <name>`, agent flags or `--t3-discussion`, `-y`, `-f`, `-s` |
| `migrate` | Convert a Trellis installation | `--dry-run`, `-y`, `--opencode-version <version>` |
| `upgrade` | Update the global CLI and refresh the current initialized project | `--dry-run`, `--tag <tag-or-version>` |
| `refresh` | Update managed project files | `--dry-run`, `--json`, agent flags or `--t3-discussion`, `--opencode-version <version>` |
| `doctor` | Inspect configuration, files, and the last observed hook result | `--json` |
| `status` | Review selected work, project counts and last observed hooks | `--json` |
| `platforms` | List configured agents | `--json` |
| `task` | Create and continue multi-step work | `create`, `list`, `find`, `context`, `show`, `select`, `pause`, `resume`, `permission`, step checks, `complete` |
| `uninstall` | Remove the project's integration and all of `.trellis/` | `--dry-run`, `-y` |

Init and refresh accept `--claude`, `--codex`, `--cursor`, `--opencode`, `--pi`, `--omp`, `--kiro`, `--dsh`, `--codebuddy`, `--zcode`, and `--antigravity`, or the standalone `--t3-discussion` profile. OpenCode also accepts `--opencode-version 1|2`. `--t3-discussion` cannot be combined with classic host flags; it scaffolds a Python-free, hookless `AGENTS.md`, `docs/{README.md,specs,reports,archive}`, `.agents/skills/mini-trellis-t3-spec-sync/SKILL.md`, and (for non-Git or unborn repositories) an isolated initial Git commit of T3-owned scaffold files only. `task` is disabled in `t3-discussion` projects.

For init, `-y` accepts defaults, `-s` skips existing files, and `-f` overwrites existing files. Prefer ordinary init and review its prompts when adding an integration. Refresh applies normal managed updates directly; replacements requiring confirmation are listed in one `[y/N]` prompt. See [upgrade and refresh](upgrade.md).

Creation defaults to inspection only; use `--implement` only when implementation is already authorized. Provide one explicit `--check` for every step.

Use `task` for work that changes files in ordered steps and needs follow-up. Discussion, read-only checks, and small changes do not need a task. Each record lives at `.trellis/tasks/<task-name>.md`. `context` shows the current task, permission, step status and required check. When an active task has one remaining step or all steps have passed, the preview also lists the completion conditions. Open the original if they are too long to include in full.

```bash
mini-trellis task create --title "callback-retry-adjustment" --goal "Implement the retry rule in the contract" --scope "src/ and related tests" --reference docs/callback-contract.md --done "Relevant tests pass" --step "Check current behavior" --check "Compare code with the contract" --step "Implement and verify" --check "Run relevant tests and confirm they pass"
mini-trellis task context
mini-trellis task step-start callback-retry-adjustment 1
mini-trellis task step-complete callback-retry-adjustment 1 --result "Source and contract checked" --passed
```

Creation selects the task when the session is known. The `permission` command separately stores whether implementation is allowed and should change to `implement` only after the user clearly authorizes it. If no task is selected or the current task is unclear, use `task list` and ask the user to choose. Completed records stay in place and are not restored automatically.

`create --check` defines what to verify. Look for `Step status` in `task context`. Use `step-start` to enter `in_progress` before recording a result. Use `step-complete <id> <number> --result "evidence" --passed` for a verified pass or `step-fail <id> <number> --result "reason"` for an observed failure. If the check could not run, report the blocker and leave the step open.

After resuming, check which tools are available this turn. If the shell is unavailable, state what is known and what remains unverified. If the assistant still assumes Bash is unavailable after you restore it, try “Bash is available again. Run only `mini-trellis task context` and `mini-trellis task step-complete --help` to check the current step and flags. Leave progress unchanged.” Use the project's CLI entry point for both commands.

## Find and continue the original

In `mini-trellis doctor --json`, `task-binding` distinguishes a session selection (`bound`), an explicit fallback (`explicit-file`), no selection (`unbound`), no unique session identity (`no-session`) and an unreadable selection (`unverified`). Check `task-recovery` for the path and follow any `hint`. The host's `runtime` reports the latest status, timestamp and character count. When the shared hook suppresses a duplicate and emits zero characters, `lastInjection` retains the time and size of the last nonempty output. Confirm model delivery in the client.

`mini-trellis status` reads existing project records. The rolling 30-day counts use creation times and the last update of completed tasks. Paused steps are counted separately. Journal counts refer to files. Hook status reflects local execution only. The command never selects a task. Unreadable material sets `incomplete` and appears in `warnings` in JSON output.

Repeat `--depends 3=1,2` and `--watch 1=docs/contract.md` as needed on creation. See [day-to-day use](using.md). `doctor` reports task locks and available process information without clearing them.

`mini-trellis task find [goal]` lists managed tasks and Markdown plans under `.trellis/work/` separately. Follow `--offset <next_offset>` for further pages of up to 100 entries. Ordinary plans match by path and first line. A grouped directory contributes only its `task_plan.md`. Review `issues` for gaps in coverage. Use `task context <id-or-path>` to check progress without changing the selection.

Claude Code, Codex and Antigravity use `CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID` and `ANTIGRAVITY_CONVERSATION_ID` respectively. With one reliable identity, `task select <id-or-path>` binds a relative path to that session and checkout. `task unselect <id-or-path>` clears only a matching selection. A clear event omits the task and keeps the binding. When identity is missing or ambiguous, specify an ID or path. [AGY agent commands and manual shell commands](agents.md#antigravity) can receive different session information. Unbound AGY sessions and other integrations using the shared hook, OpenCode or Pi reader can also set `MINI_TRELLIS_TASK_FILE` to an absolute path to a managed task in this checkout for the current process.

Ordinary Markdown plans provide read-only previews. Open the original to check any omitted conditions. Only managed tasks store implementation permission.

**Uninstall deletes knowledge under `.trellis/`, including spec, research, tasks, plans and journals.** Back up the content first and inspect `uninstall --dry-run`. See [upgrade and removal](upgrade.md).

## Memory commands

`mini-trellis mem check [--path relative-path] [--hygiene] [--json]` checks local documents without writing. Pass `--hygiene` (enabled automatically in `t3-discussion` projects) to check oversized active docs, deprecated/superseded specs under `docs/specs/`, and relative directory links. See [search and recall](recall.md) for status marks, duplicates, broken links and rules needing review.

| Command | Reads | Typical use |
| --- | --- | --- |
| `mem docs "query" --path <path>` | Project documents within the path, excluding archive/legacy, journals and task records | Read current files without dialogue |
| `mem recall "query" --source docs` | Project documents including archives and journals | Trace older decisions |
| `mem recall "query" --source history` | Project conversations only, incompatible with `--path` | Recover original wording |
| `mem recall "query"` | Project documents and local conversations | Find a decision or rule |
| `mem read "ref" ["ref" ...]` | Sources referenced by recall | Expand one or more excerpts |
| `mem list` | Local session metadata | Select a session |
| `mem search "keyword"` | Local conversation text | Find the discussion |
| `mem context <session-id>` | Selected conversation turns | Read a bounded excerpt |
| `mem extract <session-id>` | Cleaned conversation | Review or export a session |
| `mem projects` | Known local projects | Find the project path |

<a id="mem-options"></a>
## Memory options

| Option | Applies to | Meaning / default |
| --- | --- | --- |
| `--path <path>` | docs, recall | Restrict document discovery to this project path; no link expansion. Recall still searches dialogue. |
| `--cwd <path>` | docs, recall, read, list, search, context, extract | Choose the project; defaults to the working directory |
| `--platform <name>` | recall and session commands | `claude`, `codex`, `opencode`, `pi`, `omp`, `antigravity`, or `all`; defaults to all |
| `--global` | list, search, context, extract | Include all projects; recall rejects this option |
| `--source <kind>` | recall | `docs`, `history`, or `all`; defaults to all |
| `--continue <next>` | recall, read | Fetch the next page of recall hits or unread document text using the returned token |
| `--successor` | read | Open the verified replacement of one superseded document ref |
| `--hygiene` | check | Enable document hygiene checks (oversized active docs, deprecated active specs, directory links; auto in `t3-discussion`) |
| `--since`, `--until` | Session selection | Inclusive date bounds (`YYYY-MM-DD`) |
| `--limit N` | recall, list, search, projects | Defaults: recall 3, list/search 50, projects 30 |
| `--grep "words"` | context, extract | Match turns; multiple words use AND |
| `--turns N` | context | Matching turns to return; default 3 |
| `--around N` | context | Neighboring turns per match; default 1 |
| `--max-chars N` | recall, read, context | Output budget; defaults 3000 / 4000 / 6000 |
| `--include-children` | search, context | Merge OpenCode V1, Oh My Pi, or Antigravity child sessions into parents |
| `--phase <name>` | extract | `brainstorm`, `implement`, or `all`; defaults to all |
| `--json` | All memory commands except help | Machine-readable output |

Recall's platform filter affects transcript sources; documents still participate. Dates filter session commands, not the unified recall results. Read accepts refs from the selected project. Extract is unbounded and does not use `--max-chars`.

```bash
mini-trellis mem recall "callback retries" --limit 5 --max-chars 5000
mini-trellis mem list --platform codex --json --limit 10
mini-trellis mem context <full-session-id> --platform codex --grep "retry" --turns 3
mini-trellis mem search "callback" --cwd /path/to/project
```

<a id="skills"></a>
## Agent skills

These are instructions used inside the coding agent, rather than additional `mini-trellis` CLI subcommands.

| Skill | Use it for |
| --- | --- |
| `mini-trellis-plan` | Clarify scope, reuse an original and specify observable results |
| `mini-trellis-task` | Review progress, resume authorized work and verify evidence |
| `mini-trellis-remember` | Update the owning topic and record a dated entry when needed |
| `mini-trellis-update-spec` | Maintain a durable project convention |
| `mini-trellis-session-insight` | Organize selected conversations or text exports into project documents |
| `mini-trellis-t3-spec-sync` | Manual stage wrap-up checklist (`--t3-discussion`): sync `docs/specs/`, archive finished reports/superseded specs, and run `mem check` |

| Agent | Recording entry |
| --- | --- |
| Claude Code / OpenCode | `/mini-trellis:remember` |
| Codex / ZCode | `$mini-trellis-remember` or the named skill |
| Pi / OMP / Kiro / Antigravity | `/mini-trellis-remember` |
| Cursor / DeepSeek Harness | `mini-trellis-remember` skill |
| CodeBuddy | Named skill; CLI also supports `/mini-trellis:remember` |

Use the other skills by name in your request. See [Agent setup](agents.md) for integration-specific configuration.
