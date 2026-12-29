# <Project Name>

<One-line project summary: stack, runtime target, and repository scope.>

## Active Docs (Source of Truth — Read on Demand)

- **Doc index**: [`docs/README.md`](docs/README.md)
- **Current specs**: [`docs/specs/`](docs/specs/) — active architecture, API, and design contracts
- **Stage reports**: [`docs/reports/`](docs/reports/) — current stage verification and review reports
- **Archive**: [`docs/archive/`](docs/archive/) — finished reports and superseded specs (historical reference only)

## Hard Redlines

1. **Contract stability**: Do not change public APIs, schemas, or frozen modules unless explicitly requested.
2. **Real verification**: Run the checks below against real outputs before claiming completion.
3. **Worktree & Git discipline**: Develop in the assigned worktree/branch; never `git push` or merge `main` without explicit confirmation.
4. **No workflow bloat**: Keep source-of-truth knowledge in `AGENTS.md` and `docs/specs/`; do not add `.trellis/tasks/`, session journals, or SessionStart hooks.

## Verification Commands

- `<typecheck command>` — static type check
- `<test command>` — unit / integration tests
- `<build command>` — production build check
