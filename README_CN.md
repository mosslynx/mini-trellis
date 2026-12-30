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
  <img src="https://img.shields.io/badge/python-%E2%89%A53.9-28785e?style=flat-square&amp;labelColor=173f35" alt="Python >= 3.9（经典模式）" />
</p>

<p align="center"><strong>让项目知识延续到下一次开发。</strong></p>

<p align="center">
  基于 <a href="https://github.com/Tiger-zzZ/mini-trellis">Tiger-zzZ/mini-trellis</a> 的定制分支（<code>0.5.1-local</code>）。<br/>
  在项目 Markdown 中维护架构约定、规范文档、调研结论、任务状态与会话日志，支持跨 Codex、Google Antigravity、Oh My Pi、Claude Code、OpenCode、Pi 的统一检索与记忆接力。
</p>

<p align="center">
  <a href="#051-local-核心特性">版本特性</a> ·
  <a href="#从源码安装">源码安装</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#支持的-agent-宿主">支持平台</a> ·
  <a href="docs/index_CN.md">完整文档</a> ·
  <a href="README.md">English</a>
</p>

---

## `0.5.1-local` 核心特性

[版本说明与升级步骤](docs/releases/v0.5.1-local.md) · [命令参考](docs/commands_CN.md)

`0.5.1-local` 在 100% 保持经典模式兼容的前提下，新增了严格按需启用的 **T3 讨论室模式（`--t3-discussion`）**、**Oh My Pi（`--platform omp`）原生本地历史读取**、**文档卫生门禁（`mem check --hygiene`）**，并合入了面向 **Codex + Antigravity + Oh My Pi** 常用栈的官方 `v0.5.0+` 核心增强。

### `0.5.1-local` 新增能力

- **严格 Opt-in 的 T3 讨论室轻量模式（`--t3-discussion`）**：
  - **免 Python、零运行时干扰**：`mini-trellis init --t3-discussion` 不安装任何 Hook、`.trellis/scripts/`、`.trellis/tasks/` 或会话 `journal`，避免多 Agent 讨论室与 worktree 产生锁竞争或上下文膨胀。
  - **Git 基线安全初始化**：已有 `HEAD` 的仓库完全不动提交历史；空非 Git 目录或 0 提交仓库通过独立临时 `GIT_INDEX_FILE` 仅提交 T3 受管白名单脚手架（绝不夹带用户已有暂存区或预存文件），让 T3 讨论室 worktree 开箱即用。
  - **精简文档结构与阶段收尾技能**：自动生成通用 `AGENTS.md`、`docs/{README.md,specs,reports,archive}` 以及纯手动阶段收尾技能 `.agents/skills/mini-trellis-t3-spec-sync/SKILL.md`（Codex、Antigravity、Oh My Pi 原生可读），并在 `refresh`、`doctor`、`status`、`mem`、`uninstall` 全生命周期保持与经典模式严格隔离。
- **文档卫生检查门禁（`mem check --hygiene`）**：
  - 在 `t3-discussion` 模式下自动开启，经典模式或任意仓库可通过 `mini-trellis mem check --hygiene` 按需调用。
  - 原生识别 `docs/archive/` 与 `doc/archive/` 归档目录；自动检出超长活跃文档（`oversized-doc`，> 20 KB 或 > 400 行）、滞留在 `docs/specs/` 下的已废弃或旧版本规范（`deprecated-spec`），并以 `O(n)` 线性扫描校验相对 Markdown 文件与目录链接（支持嵌套括号）。
- **Oh My Pi（`--platform omp`）原生会话历史检索**：
  - `mem list / search / context / extract / recall --platform omp` 原生解析 `~/.omp/agent/sessions`（兼容 OMP v19 首行 `title` + 次行 `session` 头格式、根目录与子目录分桶、自定义 `sessionDir`，以及按项目归属隔离的 `--include-children` 子代理会话合并）。
- **同步官方 `v0.5.0+` 核心增强（PR `#30`、`#32`、`#34`、`#38`、`#39`、`#43`）**：
  - **Codex 压缩与归档会话读取**：基于 `fzstd` 流式读取 `.jsonl.zst` 及 `~/.codex/archived_sessions`，先按项目过滤再去重明文与压缩记录。
  - **全量检索与分页回读**：移除固定的文件/链接/会话扫描上限，修复长前言 JSONL 元数据读取，新增 `mem recall` / `mem read` 的 `--continue <next>` 分页续读与 `mem read --successor` 替代文档直达。
  - **缓存友好与安全加固**：OMP/Pi 扩展按会话缓存静态 `sections["mini_trellis"]`（保留实时 `currentTaskContext` 不进静态缓存），新增 `AGENTS.md` 损坏受管标记保护，以及 `uninstall` 默认取消（`[y/N]`）与严格路径归属校验。

### 延续的 `0.5.0-local` 与 `v0.4.4` 能力

- **按会话绑定的 `task` 跟进与实施权限门禁**（经典模式）：在 Codex、Claude Code 和 Antigravity 中按会话选择任务，支持前置依赖（`--depends`）、文件监听复核（`--watch`）、局部暂停与显式实施授权。
- **完整的 Google Antigravity 支持**：支持 `--platform antigravity` 多工作区与 `--include-children` 原生历史检索，以及 `SessionStart` + `PreInvocation` 压缩检查点恢复。
- **中文词法检索与 `.trellis/index.md` 目录**：支持中文分词评分、多段落证据回读与 4,000 字符完整块预算内的启动导航。

![项目中的约定、调研和验证记录，如何在后续会话中复用](docs/assets/knowledge-zh.svg)

---

## 核心能力速览

| 能力 | 用法 |
| --- | --- |
| **保存项目知识** | 在 `README`、`docs/`、`.trellis/spec/` 与 `.trellis/research/` 中维护项目规范与结论。 |
| **T3 讨论室轻量模式** | `mini-trellis init --t3-discussion`：免 Python、零 Hook 的 `docs/{specs,reports,archive}` + Git 基线冷启动。 |
| **文档健康与卫生门禁** | `mini-trellis mem check [--hygiene] [--path <dir>]` 检查断链、替代链、重复正文、膨胀文档与滞留旧规范。 |
| **文档与多平台历史检索** | `mini-trellis mem docs "<query>" [--path <dir>]` 查现行文档；`mem recall` 混合检索；`mem read "<ref>" [--continue <tok>] [--successor]` 按需展开或跳至新规范。 |
| **分步骤任务跟进（经典）** | `mini-trellis task` 记录范围、步骤、核验与实施授权，详见[日常使用](docs/using_CN.md)。 |
| **安全升级与体检** | `mini-trellis refresh [--dry-run]` 安全刷新受管资产；`mini-trellis doctor` 与 `mini-trellis status` 只读诊断状态。 |

---

## 从源码安装

环境要求：**Node.js ≥ 18.17**、**pnpm ≥ 10**、**Git**（经典模式宿主 Hook 与 `task` 脚本需 **Python ≥ 3.9**；`--t3-discussion` 模式无需 Python）。

```bash
git clone https://github.com/mosslynx/mini-trellis.git
cd mini-trellis
pnpm install
pnpm build

# 将本地 CLI 链接到全局，使 `mini-trellis` 命令指向当前构建
cd packages/cli
npm link

# 验证版本
mini-trellis --version
# -> 0.5.1-local
```

> 后续拉取更新后只需在仓库根目录重新执行 `pnpm build`，全局链接的 `mini-trellis` 会自动生效。

---

## 快速开始

在目标项目初始化经典多宿主模式：

```bash
# 按需组合日常使用的宿主参数
mini-trellis init -u your-name --codex --antigravity --omp
mini-trellis doctor
```

或初始化 **T3 讨论室轻量模式**（免 Python、无 Hook、自动确保 Git `HEAD` 基线）：

```bash
mini-trellis init --t3-discussion
mini-trellis doctor
```

升级已有项目中的受管文件：

```bash
mini-trellis refresh --dry-run
mini-trellis refresh
mini-trellis doctor
```

常用文档检索、卫生检查与历史对话查询：

```bash
# 检索当前项目文档（可按目录限定范围）
mini-trellis mem docs "回调 幂等" --path docs/

# 只读检查文档断链、膨胀文件与废弃规范（t3-discussion 模式自动开启 --hygiene）
mini-trellis mem check --hygiene

# 混合检索项目文档与本地历史对话（支持 --continue 分页续读）
mini-trellis mem recall "deadlock"
mini-trellis mem recall "deadlock" --continue "<next-token>"

# 读取 Oh My Pi、Antigravity 或 Codex（含 .jsonl.zst 与归档）原生本地会话
mini-trellis mem list --platform omp
mini-trellis mem search "compact" --platform antigravity --include-children
mini-trellis mem search "handoff" --platform codex

# 展开真实 ref，或直接打开被替代文档的最新有效规范
mini-trellis mem read "<ref-from-recall>"
mini-trellis mem read "<superseded-ref>" --successor
```

---

## 支持的 Agent 宿主

| 宿主 / 模式 | 初始化参数 | 钩子 / 技能入口 | 原生本地历史读取（`mem`） |
| --- | --- | --- | --- |
| **Codex** | `--codex` | `SessionStart` 钩子 + `.agents/skills` | 支持（`--platform codex`，含 `.jsonl.zst` 与 `archived_sessions`） |
| **Google Antigravity** | `--antigravity` | `SessionStart` + `PreInvocation` 钩子 + `.agents/skills` | 支持（`--platform antigravity`、`--include-children`） |
| **Oh My Pi (OMP)** | `--omp` | 原生 `.omp/` 扩展（带静态分段缓存）+ 提示词/技能 | 支持（`--platform omp`、`--include-children`） |
| **Pi** | `--pi` | `.pi/` 扩展（带静态分段缓存）+ 提示词 + `.agents/skills` | 支持（`--platform pi`） |
| **Claude Code** | `--claude` | `SessionStart` 钩子 + 技能/命令 | 支持（`--platform claude`） |
| **OpenCode V1 / V2** | `--opencode` | 插件入口 + 技能/命令 | V1 原生支持（`--platform opencode`、`--include-children`）；V2 手动导出 |
| **T3 讨论室模式** | `--t3-discussion` | 无 Hook `AGENTS.md` + `docs/` + `mini-trellis-t3-spec-sync` 技能 | 配合 `--platform codex / antigravity / omp / claude` 检索 |
| **ZCode / DSH / Cursor / CodeBuddy / Kiro** | `--zcode` / `--dsh` / `--cursor` / `--codebuddy` / `--kiro` | 宿主钩子或技能 | 手动导出文本（项目文档走 `mem recall`） |

更多宿主配置与命令参数详见 [Agent 配置](docs/agents_CN.md) 与 [命令参考](docs/commands_CN.md)。

---

## 开发与验证

```bash
pnpm build       # 构建 packages/core 与 packages/cli（并同步复制模板到 dist/）
pnpm typecheck   # core 与 cli 类型检查
pnpm lint        # ESLint 检查
pnpm test        # 运行 core 与 cli 全量 Vitest 测试
```

---

## 仓库结构

- [`packages/core`](packages/core/) — `mini-trellis-core`：本地文档检索、文档卫生门禁、中文词法评分、多平台会话适配器（Claude / Codex `.jsonl` & `.jsonl.zst` / OpenCode V1 / Pi / Oh My Pi / Antigravity）与分页 `recall` / `read` 核心 API。
- [`packages/cli`](packages/cli/) — `mini-trellis` 的 CLI 命令（`init`、`refresh`、`doctor`、`status`、`mem`、`task`、`migrate`、`upgrade`、`uninstall`）、经典与 `--t3-discussion` 配置器、Python 共享钩子与内置技能。
- [`docs/`](docs/index_CN.md) — 双语使用指南、命令文档、版本说明、迁移指南与评测数据。

---

## 致谢与许可

本项目派生自 [Tiger-zzZ/mini-trellis](https://github.com/Tiger-zzZ/mini-trellis)（原作者 Mindfold LLC / Tiger-zzZ）。

采用 [AGPL-3.0-only](LICENSE) 开源许可，版权声明见 [COPYRIGHT](COPYRIGHT)。
