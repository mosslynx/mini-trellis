<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark.svg" />
    <img src="docs/assets/wordmark-light.svg" alt="mini-trellis" width="460" />
  </picture>
</h1>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.5.0--local-28785e?style=flat-square&amp;labelColor=173f35" alt="version 0.5.0-local" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-64766f?style=flat-square&amp;labelColor=173f35" alt="AGPL-3.0 license" /></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A518.17-28785e?style=flat-square&amp;labelColor=173f35" alt="Node.js >= 18.17" />
  <img src="https://img.shields.io/badge/python-%E2%89%A53.9-28785e?style=flat-square&amp;labelColor=173f35" alt="Python >= 3.9" />
</p>

<p align="center"><strong>Project knowledge, ready for the next session.</strong></p>

<p align="center">
  A customized fork of <a href="https://github.com/Tiger-zzZ/mini-trellis">Tiger-zzZ/mini-trellis</a> (<code>0.5.0-local</code>).<br/>
  Keep conventions, research, tasks, and session journals in project Markdown; search local docs and agent history across Claude Code, Codex, Antigravity, ZCode, and DeepSeek Harness.
</p>

<p align="center">
  <a href="#whats-in-050-local">What's New</a> ·
  <a href="#installation-from-source">Install</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#supported-agents">Supported Agents</a> ·
  <a href="docs/index.md">Docs</a> ·
  <a href="README_CN.md">简体中文</a>
</p>

---

## What's in `0.5.0-local`

[Release notes and upgrade steps](docs/releases/v0.5.0-local.md) · [Command reference](docs/commands.md)

Select tasks per conversation in Codex, Claude Code and Antigravity. When another window changes the selected task, AGY checks the latest state before the next model call. Run `mini-trellis doctor` to see how the task was selected, the last hook run and the most recent nonempty output.

This repository combines **local workflow customizations** with selective **upstream `v0.4.4` improvements** (focused on daily coding hosts; Factory Droid and Trae are intentionally excluded):

### Local Customizations

The integration keeps a single v1 task record per goal. Each session selects its own task. Existing Markdown plans stay in place for read-only review. Selection, implementation permission and progress are independent.

Use `mini-trellis status` to see current work, unresolved checks, 30-day task counts and observed hook activity. Run `mini-trellis mem check` to review knowledge findings. Both commands are read-only and skip conversation history. [Task verification](docs/using.md) supports optional prerequisites and file tracking.

- **Lightweight `task` tracking & permission gates**: `mini-trellis task` tracks multi-step progress, checks, partial pauses (`step-pause`), direction adoption (`adopt`), and explicit implementation permission without turning routine edits into ceremony.
- **Scoped document search & combined recall**: `mini-trellis mem docs "<query>" --path <path>` narrows lookups to current project docs; `mini-trellis mem recall` preserves default `"all"` search across documents and dialogue.
- **Disciplined compact recovery**: After context compaction, hooks reuse the conversation summary and selected task state without forcing unsolicited history replay or skill reloads.

### Backported from Upstream `v0.4.4`
- **Chinese lexical search & multi-section evidence**: Improved CJK tokenization/scoring, multi-section document-evidence readback, bounded document scan budgets, and strict `add_session.py --content-file` validation.
- **Multi-host isolation & `.trellis/index.md` catalog**: Prevents inherited host environment variables (`CLAUDE_PROJECT_DIR`, `CODEX_PROJECT_DIR`, `ZCODE_PROJECT_DIR`, etc.) from leaking across projects; supports curated `.trellis/index.md` navigation within a 4,000-character complete-block startup budget.
- **Full Google Antigravity support**:
  - **Native local history reader**: `mem list / search / context / recall --platform antigravity` with multi-workspace aggregation and `--include-children` sub-session merging.
  - **`PreInvocation` compact checkpoint handoff**: Delivers compact recovery context once per new tail checkpoint across partial writes, rotation, and concurrent invocations.
  - **Lossless legacy hook upgrade**: `mini-trellis refresh` upgrades legacy `SessionStart`-only `.agents/hooks.json` entries to `SessionStart` + `PreInvocation` while preserving custom launchers (including quoted `uv` paths), `enabled` flags, and unrelated hook groups.

![How project conventions, research, and verification records are reused in later sessions](docs/assets/knowledge-en.svg)

---

## Core Capabilities

| Capability | Command / Usage |
| --- | --- |
| **Keep project knowledge** | Maintain conventions and conclusions in existing `README`, `docs/`, `.trellis/spec/`, and `.trellis/research/`; link each session from a journal. |
| **Curated startup catalog** | Add `- repo/relative/path.md — when to read it` entries to `.trellis/index.md` for bounded startup orientation. |
| **Search docs & history** | `mini-trellis mem docs "<query>" [--path <dir>]` for project Markdown; `mem search` for dialogue; `mem recall` for combined search; `mem read "<ref>"` to expand excerpts. |
| **Track multi-step work** | `mini-trellis task` records scope, steps, checks, pauses, and implementation permission. See [Day-to-day guide](docs/using.md). |
| **Organize past discussions** | Use the bundled `mini-trellis-session-insight` skill to distill selected sessions or text exports into existing project docs. |
| **Upgrade & diagnose safely** | `mini-trellis refresh [--dry-run]` updates managed scripts, skills, and hooks safely; `mini-trellis doctor` verifies installation and hook health. |

---

## Installation from Source

Requires **Node.js ≥ 18.17**, **pnpm ≥ 10**, **Python ≥ 3.9**, and **Git**.

```bash
git clone https://github.com/mosslynx/mini-trellis.git
cd mini-trellis
pnpm install
pnpm build

# Link the local CLI globally so `mini-trellis` resolves to this build
cd packages/cli
npm link

# Verify
mini-trellis --version
# -> 0.5.0-local
```

> Re-run `pnpm build` in the repository root after pulling updates; because `npm link` links directly to `packages/cli`, the global `mini-trellis` binary picks up new builds automatically.

---

## Quick Start

Initialize inside any target repository:

```bash
# Combine flags for the hosts you use
mini-trellis init -u your-name --claude --codex --antigravity
mini-trellis doctor
```

Upgrade an already-initialized project after updating the CLI:

```bash
mini-trellis refresh --dry-run
mini-trellis refresh
mini-trellis doctor
```

Manual knowledge & history lookup:

```bash
# Search current project docs (optionally scoped to a path)
mini-trellis mem docs "callback idempotency" --path docs/

# Combined search across docs and local conversation history
mini-trellis mem recall "deadlock"

# Query Antigravity native history (including sub-agent sessions)
mini-trellis mem list --platform antigravity
mini-trellis mem search "compact" --platform antigravity --include-children

# Expand a returned ref only when excerpts lack context
mini-trellis mem read "<ref-from-recall>"
```

---

## Supported Agents

| Agent / Host | Init Flag | Hooks / Startup Entry | Native Local History (`mem`) |
| --- | --- | --- | --- |
| **Claude Code** | `--claude` | `SessionStart` hook + skills/commands | Yes (`--platform claude`) |
| **Codex** | `--codex` | `SessionStart` hook + skills | Yes (`--platform codex`) |
| **Google Antigravity** | `--antigravity` | `SessionStart` + `PreInvocation` hook + `.agents/skills` | Yes (`--platform antigravity`, `--include-children`) |
| **ZCode** | `--zcode` | `SessionStart` hook + `.agents/skills` | Export-based (`mem recall` for project docs) |
| **DeepSeek Harness (DSH)** | `--dsh` | `.dsh/skills` | Export-based (`mem recall` for project docs) |
| **OpenCode V1 / V2** | `--opencode` | Plugin entry + skills/commands | V1 native (`--platform opencode`, `--include-children`); V2 export-based |
| **Pi / OMP** | `--pi` / `--omp` | Extension + skills/prompts | Pi native (`--platform pi`) |
| **Cursor / CodeBuddy / Kiro** | `--cursor` / `--codebuddy` / `--kiro` | Host hooks + skills | Export-based (`mem recall` for project docs) |

See [Agent setup](docs/agents.md) and [Commands](docs/commands.md) for host-specific details.

---

## Development & Verification

```bash
pnpm build       # Build packages/core and packages/cli (copies templates to dist/)
pnpm typecheck   # Type-check core and cli
pnpm lint        # ESLint across core and cli
pnpm test        # Run Vitest suites (core + cli)
```

> **Windows note**: On Windows without elevated symlink privileges, 5 POSIX permission/file-symlink tests in `packages/core` (`chmod(0)` / `fs.symlinkSync`) require Linux or WSL to pass; the full suite passes cleanly on Linux/WSL (`808 passed, 0 failed`).

---

## Repository Structure

- [`packages/core`](packages/core/) — `mini-trellis-core`: local document indexing/search, lexical scoring, multi-platform conversation adapters (Claude, Codex, OpenCode, Pi, Antigravity), and recall/read APIs.
- [`packages/cli`](packages/cli/) — `mini-trellis` CLI commands (`init`, `refresh`, `doctor`, `status`, `mem`, `task`, `migrate`, `uninstall`), host configurators, Python shared hooks, and bundled skills.
- [`docs/`](docs/index.md) — User guides, command reference, migration notes, and benchmarks.

---

## Credits & License

Forked from and built upon [Tiger-zzZ/mini-trellis](https://github.com/Tiger-zzZ/mini-trellis) (originally by Mindfold LLC / Tiger-zzZ).

Licensed under [AGPL-3.0-only](LICENSE). See [COPYRIGHT](COPYRIGHT) for full attribution details.
