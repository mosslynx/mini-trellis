<!-- TRELLIS:START -->
## Document Maintenance (T3 Discussion Room)

- **Discussion threads stay read-only**: Multi-agent discussion, review, and summary threads read current docs without maintaining task state machines or journal logs.
- **Implementer wraps up specs**: Before finishing an implementation stage, update only affected files under `docs/specs/` (keep them concise and reflect only current truth).
- **Archive finished & superseded docs**: Move completed stage reports from `docs/reports/` and superseded specs from `docs/specs/` into `docs/archive/` so active search stays clean.
- **Manual spec-sync skill**: Invoke `mini-trellis-t3-spec-sync` manually at stage wrap-up (no SessionStart or PreInvocation hooks are installed).
- **Document gatekeeper**: Run `mini-trellis mem check` before closing a stage to catch oversized active docs, superseded active specs, and broken relative links; use `mini-trellis mem docs "<query>"` for current-doc recall.

Managed by mini-trellis (t3-discussion). Edits outside this block are preserved.
<!-- TRELLIS:END -->
