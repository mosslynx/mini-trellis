# Search and recall

Read current referenced files first. Use `mem docs` for missing project facts, optionally restricting a file or directory with `--path`; it excludes archive/legacy, journals and task records and never reads dialogue. Use `search`, `list`, and `context` for specific conversation evidence. Explicit `recall` retains combined search, including archives.

Use `mem docs` for current documents. `mem recall` defaults to `--source all`, where `--path` limits documents and project conversations still participate. `--source docs` includes archives and journals. `--source history` accepts no document path. Read checks the original scope, project ownership and content fingerprint again.

## Review project knowledge

`mini-trellis mem check [--hygiene] --json` inspects local documents. Use `--path docs` to narrow the scope. It checks relative Markdown file links, replacements, duplicates, pending proposals and review dates. With `--hygiene` (enabled automatically in `t3-discussion` projects), it also flags oversized active documents (`oversized-doc`, > 20 KB or > 400 lines), retired or version-superseded specs left under `docs/specs/` (`deprecated-spec`), and relative directory links (including nested parentheses). It never fetches external URLs, reads dialogue or deletes content. Different values for the same named key across files are labeled `conflict-candidate`. Check meaning, scope and exceptions before acting. Conflicts in free prose still need human or agent review.

Optional Markdown front matter can include the following fields.

```yaml
---
status: active
review_by: 2027-06-01
---
```

Use `active` for current rules, `proposed` for open ideas, `planned` for approved future work, `implemented` for delivered work and `deprecated` for retired rules. Use `superseded` and a project-relative `superseded_by` for a replacement. Review dates are reminders based on the UTC calendar day. Check `warnings` for incomplete scans.

For comparable query and identifier matches, task references, project specs and documents in the working directory receive preference. Proposed, planned and retired documents remain discoverable at a lower priority. References never expand `--path` or the permitted corpus.

## Find a source and read it

```bash
mini-trellis mem docs "callback retries"
mini-trellis mem read "<ref-from-recall>"
```

By default, recall returns up to three matches within a 3,000-character stdout budget, including references and status. Read uses a 4,000-character batch budget. Both accept `--max-chars`; recall also accepts `--limit`.

Illustrative output:

```text
[doc] .trellis/spec/backend/callbacks.md:1  § Callback retries  strong
  ref: <ref-from-recall>
  Transient failures receive at most four total attempts, including the first.
```

Copy the actual `ref` from your output. References encode source locations, and a later read can report that the source changed. When more recall hits or unread document text remain, pass the returned token to `--continue <next>`. A `superseded` result points to its replacement, and `mini-trellis mem read "<ref>" --successor` opens the verified replacement directly; see [changed decisions](writing-notes.md#changed-decisions).

<a id="sources"></a>
## Document sources

| Location | Discovery |
| --- | --- |
| `.trellis/spec/`, `research/`, `workspace/` | Markdown, including Git-ignored knowledge |
| Repository root | `README*.md`, `AGENTS.md`, `CLAUDE.md` |
| `docs/` and `doc/` | Markdown and MDX, read as text |
| Relative Markdown links | One bounded expansion level within the repository |

Ordinary documents respect `.gitignore`. `docs/archive/` and `doc/archive/` are recognized as archived documentation alongside `.trellis/` legacy archives. Runtime files, scripts, secret-like filenames, and dependency/build directories are excluded. Warnings and `incomplete` identify any unreadable sources.

The local transcript readers cover Claude Code, Codex (`.jsonl`, `.jsonl.zst`, and `~/.codex/archived_sessions`), OpenCode V1, Pi, Oh My Pi (OMP), and Google Antigravity. Platform support is listed in [Agent setup](agents.md#capabilities).

## Choose a useful query

Use terms or identifiers present in the source, such as `callback retries`, an API name, or a filename. If a broad query is unhelpful, use a distinctive term from the module. A current note containing the answer can rank ahead of an archived note that mainly matches the title. Explicit paths and identifiers remain useful for finding older material.

## Locate a conversation

```bash
mini-trellis mem search "callback retries" --platform claude
mini-trellis mem list --platform claude --json --limit 10
mini-trellis mem context <full-session-id> --platform claude --grep "retry"
```

Session commands default to the current project. Use `--cwd /path/to/project` to select another project, or `--global` on session commands to broaden the scope. `recall` is always project-scoped and rejects `--global`. A platform filter narrows transcript sources; project documents still participate in recall.

`mem projects` lists known project paths. Text output can shorten session IDs; copy the full ID from JSON for context lookup. Ambiguous IDs are reported so you can narrow the project and platform.

<a id="compact"></a>
## After compact

Reuse the summary and current task state first. Compaction alone requires no history search, skill reload, or new memory record. Restore permission from the current task, never infer it from old dialogue. Unadopted ideas stay in the summary and do not become business requirements.

Only retrieve a specific missing fact. Use `mem docs "query" --path docs/relevant.md` for project files. For missing dialogue evidence, select the session and use `mem context <full-session-id> --platform codex --grep "specific keyword"`. Context without `--grep` still supports explicit retrieval of bounded pre-compaction turns; startup does not request it by default.

## Interpret status

- `truncated`: more content or matches exist than fit the result limit or output budget.
- `incomplete`: some sources could not be fully searched. Read the warning before concluding that no record exists.
- `session-history-missing` / `session-history-unreadable`: the selected history has not been found or cannot be read.
- `opencode-v2-history-unsupported`: V2 transcripts were skipped; project documents and V1 history are still searchable.

Next: [command options](commands.md#mem-options) or [troubleshooting](troubleshooting.md).
