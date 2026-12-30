<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark.svg" />
    <img src="docs/assets/wordmark-light.svg" alt="mini-trellis" width="460" />
  </picture>
</h1>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.5.1--local-28785e?style=flat-square&amp;labelColor=173f35" alt="version 0.5.1-local" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-64766f?style=flat-square&amp;labelColor=173f35" alt="AGPL-3.0 license" /></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A518.17-28785e?style=flat-square&amp;labelColor=173f35" alt="Node.js >= 18.17" />
  <img src="https://img.shields.io/badge/python-%E2%89%A53.9-28785e?style=flat-square&amp;labelColor=173f35" alt="Python >= 3.9 (classic mode)" />
</p>

<p align="center"><strong>Project knowledge, ready for the next session.</strong></p>

<p align="center">
  A customized fork of <a href="https://github.com/Tiger-zzZ/mini-trellis">Tiger-zzZ/mini-trellis</a> (<code>0.5.1-local</code>).<br/>
  Keep conventions, specs, research, tasks, and session journals in project Markdown; search local docs and agent history across Codex, Google Antigravity, Oh My Pi, Claude Code, OpenCode, and Pi.
</p>

<p align="center">
  <a href="#whats-in-051-local">What's New</a> ·
  <a href="#installation-from-source">Install</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#supported-agents">Supported Agents</a> ·
  <a href="docs/index.md">Docs</a> ·
  <a href="README_CN.md">简体中文</a>
</p>

---

## What's in `0.5.1-local`

[Release notes and upgrade steps](docs/releases/v0.5.1-local.md) · [Command reference](docs/commands.md)

`0.5.1-local` adds an opt-in **T3 Discussion Room (`--t3-discussion`)** lightweight profile, **native Oh My Pi (`--platform omp`)** session history retrieval, **document hygiene checks (`mem check --hygiene`)**, and selective **upstream `v0.5.0+` improvements** tailored for daily **Codex + Antigravity + Oh My Pi** workflows — with zero regressions to classic mode.

### Highlights in `0.5.1-local`

- **Opt-in T3 Discussion Room profile (`--t3-discussion`)**:
  - **Python-free & hookless**: `mini-trellis init --t3-discussion` installs zero hooks, `.trellis/scripts/`, `.trellis/tasks/`, or session journals — keeping multi-agent discussion worktrees lean.
  - **Isolated Git baseline bootstrap**: Leaves existing `HEAD` repositories untouched; initializes non-Git or unborn repositories using a temporary `GIT_INDEX_FILE` that commits only the explicit T3-owned scaffold allowlist (never sweeping pre-staged user files) so worktree creation works immediately.
  - **Lean docs & manual stage wrap-up**: Scaffolds a model-agnostic `AGENTS.md`, `docs/{README.md,specs,reports,archive}`, and `.agents/skills/mini-trellis-t3-spec-sync/SKILL.md` (natively discovered by Codex, Antigravity, and Oh My Pi). All lifecycle commands (`refresh`, `doctor`, `status`, `mem`, `uninstall`) enforce strict profile isolation.
- **Document hygiene gate (`mem check --hygiene`)**:
  - Automatically enabled in `t3-discussion` projects and available opt-in anywhere via `mini-trellis mem check --hygiene`.
  - Recognizes `docs/archive/` and `doc/archive/`, flags oversized active docs (`oversized-doc`, > 20 KB or > 400 lines) and retired/version-superseded specs left under `docs/specs/` (`deprecated-spec`), and validates relative Markdown file/directory links (including nested parentheses) in linear `O(n)` time.
- **Native Oh My Pi (`--platform omp`) session history**:
  - `mem list / search / context / extract / recall --platform omp` reads `~/.omp/agent/sessions` (including OMP v19 `title` + `session` two-line JSONL headers, root and subdirectory buckets, custom `sessionDir`, and project-scoped `--include-children` sub-agent merging).
- **Synced upstream `v0.5.0+` improvements (PRs `#30`, `#32`, `#34`, `#38`, `#39`, `#43`)**:
  - **Codex compressed & archived history**: Streaming `.jsonl.zst` reader (`fzstd`) plus `~/.codex/archived_sessions` discovery, filtering by project before deduplicating plain/compressed transcripts.
  - **Unbounded recall & pagination**: Removes fixed file/link/session scan caps, fixes long JSONL preambles, and adds `--continue <next>` pagination on `mem recall` / `mem read` plus `mem read --successor`.
  - **Prompt cache & safety hardening**: Cached `sections["mini_trellis"]` in the OMP/Pi extension (keeping live `currentTaskContext` uncached), damaged `AGENTS.md` marker protection, and `uninstall` default-cancel (`[y/N]`) with strict path ownership checks.

### Retained `0.5.0-local` & `v0.4.4` Capabilities

- **Per-conversation `task` tracking & permission gates** (classic mode): Select tasks per conversation in Codex, Claude Code, and Antigravity; track step dependencies (`--depends`), watched files (`--watch`), pauses, and explicit implementation permission.
- **Full Google Antigravity support**: Native `--platform antigravity` multi-workspace & `--include-children` history reader, plus `SessionStart` + `PreInvocation` compact checkpoint handoff.
- **Chinese lexical search & `.trellis/index.md` catalog**: CJK tokenization/scoring, multi-section evidence readback, and curated startup navigation within a 4,000-character budget.

![How project conventions, research, and verification records are reused in later sessions](docs/assets/knowledge-en.svg)

---

## Core Capabilities

| Capability | Command / Usage |
| --- | --- |
| **Keep project knowledge** | Maintain conventions and specs in `README`, `docs/`, `.trellis/spec/`, and `.trellis/research/`. |
| **Lightweight T3 Discussion profile** | `mini-trellis init --t3-discussion` for hookless, Python-free `docs/{specs,reports,archive}` + Git baseline bootstrap. |
| **Check document health & hygiene** | `mini-trellis mem check [--hygiene] [--path <dir>]` checks links, lineage, duplicates, oversized docs, and stale specs. |
| **Search docs & agent history** | `mini-trellis mem docs "<query>" [--path <dir>]` for active docs; `mem recall` for combined search; `mem read "<ref>" [--continue <tok>] [--successor]` to expand excerpts. |
| **Track multi-step work (classic)** | `mini-trellis task` records scope, steps, checks, pauses, and implementation permission. See [Day-to-day guide](docs/using.md). |
| **Upgrade & diagnose safely** | `mini-trellis refresh [--dry-run]` updates managed assets safely; `mini-trellis doctor` and `mini-trellis status` inspect installation health. |

---

## Installation from Source

Requires **Node.js ≥ 18.17**, **pnpm ≥ 10**, and **Git** (**Python ≥ 3.9** is required for classic host hooks and `task` scripts; `--t3-discussion` requires no Python).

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
# -> 0.5.1-local
```

> Re-run `pnpm build` in the repository root after pulling updates; because `npm link` links directly to `packages/cli`, the global `mini-trellis` binary picks up new builds automatically.

---

## Quick Start

Initialize a classic multi-host repository:

```bash
# Combine flags for the hosts you use
mini-trellis init -u your-name --codex --antigravity --omp
mini-trellis doctor
```

Or initialize a lightweight **T3 Discussion Room** repository (no Python, hooks, or task journals):

```bash
mini-trellis init --t3-discussion
mini-trellis doctor
```

Upgrade an already-initialized project after updating the CLI:

```bash
mini-trellis refresh --dry-run
mini-trellis refresh
mini-trellis doctor
```

Manual knowledge, hygiene, and history lookup:

```bash
# Search current project docs (optionally scoped to a path)
mini-trellis mem docs "callback idempotency" --path docs/

# Run read-only document & link checks (add --hygiene outside t3-discussion)
mini-trellis mem check --hygiene

# Combined search across docs and local conversation history (with pagination)
mini-trellis mem recall "deadlock"
mini-trellis mem recall "deadlock" --continue "<next-token>"

# Query Codex (.jsonl + .jsonl.zst + archived), Antigravity, or Oh My Pi history
mini-trellis mem list --platform omp
mini-trellis mem search "compact" --platform antigravity --include-children
mini-trellis mem search "handoff" --platform codex

# Expand a returned ref (or jump to its verified successor)
mini-trellis mem read "<ref-from-recall>"
mini-trellis mem read "<superseded-ref>" --successor
```

---

## Supported Agents

| Agent / Profile | Init Flag | Hooks / Startup Entry | Native Local History (`mem`) |
| --- | --- | --- | --- |
| **Codex** | `--codex` | `SessionStart` hook + `.agents/skills` | Yes (`--platform codex`, incl. `.jsonl.zst` & `archived_sessions`) |
| **Google Antigravity** | `--antigravity` | `SessionStart` + `PreInvocation` hook + `.agents/skills` | Yes (`--platform antigravity`, `--include-children`) |
| **Oh My Pi (OMP)** | `--omp` | Native `.omp/` extension (cached section) + prompts/skills | Yes (`--platform omp`, `--include-children`) |
| **Pi** | `--pi` | `.pi/` extension (cached section) + prompts + `.agents/skills` | Yes (`--platform pi`) |
| **Claude Code** | `--claude` | `SessionStart` hook + skills/commands | Yes (`--platform claude`) |
| **OpenCode V1 / V2** | `--opencode` | Plugin entry + skills/commands | V1 native (`--platform opencode`, `--include-children`); V2 export-based |
| **T3 Discussion Room** | `--t3-discussion` | Hookless `AGENTS.md` + `docs/` + `mini-trellis-t3-spec-sync` skill | Works with `--platform codex / antigravity / omp / claude` |
| **ZCode / DSH / Cursor / CodeBuddy / Kiro** | `--zcode` / `--dsh` / `--cursor` / `--codebuddy` / `--kiro` | Host hooks or skills | Export-based (`mem recall` for project docs) |

See [Agent setup](docs/agents.md) and [Commands](docs/commands.md) for host-specific details.

---

## Development & Verification

```bash
pnpm build       # Build packages/core and packages/cli (copies templates to dist/)
pnpm typecheck   # Type-check core and cli
pnpm lint        # ESLint across core and cli
pnpm test        # Run Vitest suites (core + cli)
```

---

## Repository Structure

- [`packages/core`](packages/core/) — `mini-trellis-core`: local document indexing/search, document hygiene checks, CJK lexical scoring, multi-platform conversation adapters (Claude, Codex `.jsonl`/`.jsonl.zst`, OpenCode V1, Pi, Oh My Pi, Antigravity), and paginated `recall` / `read` APIs.
- [`packages/cli`](packages/cli/) — `mini-trellis` CLI commands (`init`, `refresh`, `doctor`, `status`, `mem`, `task`, `migrate`, `upgrade`, `uninstall`), classic & `--t3-discussion` configurators, Python shared hooks, and bundled skills.
- [`docs/`](docs/index.md) — Bilingual user guides, command reference, release notes, migration notes, and benchmarks.

---

## Credits & License

Forked from and built upon [Tiger-zzZ/mini-trellis](https://github.com/Tiger-zzZ/mini-trellis) (originally by Mindfold LLC / Tiger-zzZ).

Licensed under [AGPL-3.0-only](LICENSE). See [COPYRIGHT](COPYRIGHT) for full attribution details.
