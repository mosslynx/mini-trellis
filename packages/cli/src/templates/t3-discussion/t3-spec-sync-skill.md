---
name: mini-trellis-t3-spec-sync
description: "Manual stage wrap-up checklist for T3 Discussion Room implementers: sync affected docs/specs/, archive finished reports and superseded specs to docs/archive/, and run mini-trellis mem check. Invoke explicitly when wrapping up an implementation stage; never run during read-only discussion threads."
---

# T3 Discussion Room Spec Sync

Use this skill manually when wrapping up an implementation stage so the next discussion or implementation thread inherits clean, current documentation.

## Scope

- Run only in an implementation worktree at stage wrap-up (never in read-only discussion, review, or summary threads).
- Do not create `.trellis/tasks/`, session journals, or host hooks.

## Checklist

1. **Sync affected specs (`docs/specs/`)**
   - Update only specs whose behavior, interfaces, or constraints changed in this stage.
   - Keep each spec concise and focused on current truth — remove stale planned/TODO statements that are now implemented.
   - Split oversized active docs (> 20 KB or > 400 lines) instead of appending unbounded history.
2. **Archive completed & superseded docs (`docs/archive/`)**
   - Move finished stage reports from `docs/reports/` into `docs/archive/`.
   - Move superseded or deprecated specs from `docs/specs/` into `docs/archive/` and update links in `AGENTS.md` or `docs/README.md` to point only to active docs.
3. **Run the document gatekeeper**
   - Run `mini-trellis mem check` (hygiene checks run automatically in the `t3-discussion` profile).
   - Fix any broken relative links, oversized active docs, or superseded specs left under `docs/specs/`.
   - Verify `mini-trellis mem docs "<topic>"` surfaces the updated spec cleanly.
