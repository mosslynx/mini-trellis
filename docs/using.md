# Day-to-day use

Use mini-trellis when previous decisions matter, and record conclusions that will help a later change. The examples below follow one callback fix from lookup to reuse.

## Start with one useful rule

| Starting point | First useful knowledge |
| --- | --- |
| Empty project | Confirm one real convention in discussion, then save it. Generated tool guides are not project rules. |
| Existing code and docs | Update the README, guide or topic that already explains the behavior; check implementation claims against code. |
| Existing conversations | Select the sessions or text exports to [organize](history.md); preserve corrections and source links. |
| Trellis or another tool | Follow [migration](migration.md) where applicable; continue maintaining the original knowledge files. |

After saving, follow the actual topic and journal links. Recording confirms that notes were saved; development and test outcomes still come from the work described in them. Existing documents keep their language; new notes follow the discussion or requested language.

## Look up the existing rule

```bash
mini-trellis mem docs "callback idempotency"
```

Read the source and its conditions. Expand a returned reference when the excerpt is missing context:

```bash
mini-trellis mem read "<ref-from-recall>"
```

If nothing matches, inspect the current code and relevant documentation. [Search guidance](recall.md) explains source coverage and warnings.

## Make and verify the change

Implement the fix with your usual tools. Keep the test result and any new conclusion that a future change should use. For example: repeated callbacks return the first result, and a regression test now covers duplicate delivery.

## Save the conclusion

```text
Update the existing callback spec with the confirmed idempotency rule.
Add the rejected approach and its reason to the research note.
Use mini-trellis-remember to record the changed files, verification result,
and links to these topics.
```

Check the actual topic and journal. The topic holds the current explanation; the journal records this session's changes and verification. New installations leave Git commits to you.

## Keep the project description current

Update the relevant section of the existing README, docs page, or spec. Check implemented behavior against current code or tests. Put agreed future work in a clearly identified section. Keep the file's original language, and update paths or symbol names affected by a rename.

A formatting change or rename can be handled as a normal documentation edit. Use a journal entry when the work adds knowledge worth finding later. See [writing and updating knowledge](writing-notes.md).

## Reuse it in the next session

```text
Implement attempt_limit(failure_kind, upstream_idempotent) in policy.py,
returning the total number of callback attempts. Add basic tests.
```

Give the new session the development request directly. Check the actual implementation: for the README example, idempotent transient failures allow 2 attempts, all other cases 1. If the agent misses the condition, inspect the source and retrieval before changing the rule.

Then confirm a correction to 4 total attempts for idempotent transient failures, keeping the other cases at 1. Update the same topic, retain the earlier decision's journal link, and repeat the development request in a fresh session. Ordinary spelling fixes and unconfirmed ideas need no new knowledge entry.


## Multi-step work and changes of direction

Task management is built into the CLI and uses existing agent integrations. No separate Taskmaster skill is required. Create a task only for multi-step file changes that need follow-up. Business requirements stay in their owning documents; the task stores goals, scope, references, completion conditions, steps, and actual check results.

Creation defaults to inspection only. Use `--implement` or `task permission <id> implement` only to record permission already given by the user. `pause` stops the whole task. While the task is paused, a request to “continue” alone calls for a status report. Wait for an explicit request to lift the pause. `step-pause <id> <number>` stops individual steps. Only independent work can proceed. `resume` and `step-resume` do not change implementation permission.

Discussion does not change requirements. Keep unadopted ideas only in the conversation summary, explicitly marked unadopted. If the result disappoints the user, establish the gap and discuss a correction before treating a proposal as adopted. Interpret continuation requests in context; ask when adoption is unclear.

After explicit adoption, update the business document and affected active documents, keeping archives. Read `revision` and `markdown` together with `task snapshot <id>`. Save the Markdown as a temporary proposal. Preserve existing step titles and order. Declare all affected checks and any appended steps in `--affected`. Submit with the snapshot revision.

```bash
mini-trellis task adopt <id> --base <revision> --from revised-task.md --reason "Decision explicitly adopted by the user" --affected 1,2
```

Affected step numbers refer to the replacement. The command preserves the previous task in History, resets affected checks, and sets inspection-only permission with the task paused. The agent updates business documents; the command does not interpret or edit references. If implementation was explicitly authorized too, record that permission and resume; otherwise stop after updating records. Preserve existing code until authorized implementation determines what to reuse or replace.

Before a long check, save `task revision <id>`. Pass `--base <revision>` to `step-complete`, `step-fail` or `complete`. The digest includes history. On conflict recheck scope, permission and evidence before preparing another update. Substituting a fresh revision can overwrite another decision.

`step-complete --passed --result "actual result"` records a check; it does not run tests. Use `step-fail` for failures; retries preserve old failures. Finish with `task complete <id> --result "completion conditions verified"` only after all steps pass. Startup restores a short current summary. `show` omits History; `show --history` explicitly expands it. Do not maintain duplicate progress in journals or another task ledger.

### Step dependencies, file changes and continuation

```bash
mini-trellis task create --title verify-docs --goal "Review docs" --scope "docs/" --reference docs/contract.md --done "Examples match the contract" --step "Check contract" --check "Verify clauses" --step "Review examples" --check "Compare each example" --depends 2=1 --watch 1=docs/contract.md
mini-trellis task context verify-docs
mini-trellis status
```

Only declared prerequisites block a step. `--depends 3=1,2` requires steps 1 and 2 to pass first. Prerequisites must have lower numbers. On adoption, invalidation follows declared dependencies and preserves unrelated results. Existing tasks need no migration. Refresh all participating clients before adding these optional fields because older readers cannot parse them.

Repeat `--watch number=project-relative-path` for up to 32 regular files per task, each up to 4 MiB. Use forward slashes. Passing a check saves a content digest. Later changes, missing files or unreadable inputs flag affected steps in `task context` and `status` and block completion. Previews leave the original untouched. Restarting a check resets stale results and preserves past evidence in history. Completed tasks retain their historical outcomes. Ordinary `--reference` paths provide context and ranking hints.

After `step-start` in an identified Codex, Claude Code or Antigravity session, the local runtime saves hashes of the task and its fields. Submitting the result in that session checks the starting revision by default. A conflict can then identify changes to fields such as permission or scope. Pass `--base` explicitly for other sessions, standalone terminals or long checks. Review the original and the evidence on conflict. Use `doctor` to inspect possible interrupted writers before handling a leftover lock.

### Recovery prompts

Set `MINI_TRELLIS_PROMPT` in the client environment. Choose `compact` for task facts, `standard` for the default or `enhanced` for additional tool and command guidance when space permits. Set `MINI_TRELLIS_TASK_BUDGET` to 450–1600 characters for the task block. Defaults are 600 in compact mode and 850 otherwise. The host still limits the full hook. Permission, pauses, failures, dependencies and the required check take priority. If essential constraints do not fit, stop and read the original.

## More guides

<a id="opencode-v1-and-v2"></a>
[OpenCode V1 and V2 setup](agents.md#opencode)

<a id="codebuddy-cli-and-ide"></a>
[CodeBuddy CLI and IDE setup](agents.md#codebuddy)

<a id="pi-and-omp"></a>
[Pi / OMP setup](agents.md#pi-and-omp)

<a id="kiro"></a>
[Kiro setup](agents.md#kiro)

[Antigravity setup](agents.md#antigravity)

<a id="upgrade-and-refresh"></a>
[Upgrade and refresh](upgrade.md)

<a id="zcode-zai"></a>
[ZCode setup](agents.md#zcode)

<a id="cursor"></a>
[Cursor setup](agents.md#cursor)

<a id="organize-selected-history-into-project-knowledge"></a>
<a id="turn-selected-chats-into-project-knowledge"></a>
[Organize selected history](history.md)

<a id="after-compact"></a>
[After compact](recall.md#compact)

<a id="when-something-looks-wrong"></a>
[Troubleshooting](troubleshooting.md)
