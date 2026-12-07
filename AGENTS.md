<!-- TRELLIS:START -->
# mini-trellis

This project uses mini-trellis as a memory layer. Working knowledge lives under `.trellis/`:

- `.trellis/spec/` — durable contracts (short markdown; read `index.md` first)
- `.trellis/research/` — topic inbox (`<topic>.md`; `README.md` is not a topic)
- `.trellis/workspace/` — per-developer journals

Record a session with `/mini-trellis:remember` (Claude/OpenCode), `/mini-trellis-remember` (Pi), `$mini-trellis-remember` (Codex), or the `mini-trellis-remember` skill (Cursor and DeepSeek Harness). Search past dialogue with `mini-trellis mem`. Promote lasting boundaries into spec with `mini-trellis-update-spec`.

Use the built-in `mini-trellis task` commands for complex work requiring ordered file changes and follow-up. Keep one task record in `.trellis/tasks/<id>.md`; restore only its current state. Implementation permission is separate from progress. Discussed ideas remain unadopted in the conversation summary; adopting a new direction updates affected business documents and the task, and pauses implementation until authorized. Read current files first; `mem docs` searches project documents, `mem search` searches dialogue only when needed. Compaction alone requires no skill reload or history search.

Managed by mini-trellis. Edits outside this block are preserved.
<!-- TRELLIS:END -->

## Repository maintenance

For review, acceptance, PR merges, version tags and website updates, follow [the maintenance workflow](docs/maintenance-workflow.md). npm publishing is performed manually by the maintainer.
