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

<p align="center"><strong>让项目知识延续到下一次开发。</strong></p>

<p align="center">
  基于 <a href="https://github.com/Tiger-zzZ/mini-trellis">Tiger-zzZ/mini-trellis</a> 的定制分支（<code>0.5.0-local</code>）。<br/>
  在项目 Markdown 中维护架构约定、调研结论、任务状态与会话日志，支持跨 Claude Code、Codex、Antigravity、ZCode、DeepSeek Harness 的统一检索与记忆接力。
</p>

<p align="center">
  <a href="#050-local-核心特性">版本特性</a> ·
  <a href="#从源码安装">源码安装</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#支持的-agent-宿主">支持平台</a> ·
  <a href="docs/index_CN.md">完整文档</a> ·
  <a href="README.md">English</a>
</p>

---

## `0.5.0-local` 核心特性

[版本说明与升级步骤](docs/releases/v0.5.0-local.md) · [命令参考](docs/commands_CN.md)

在 Codex、Claude Code 和 Antigravity 中按会话选择任务。其他窗口改动任务后，AGY 在下一次模型调用前检查当前状态。用 `mini-trellis doctor` 查看绑定方式、最近一次 Hook 执行和最近一次实际输出。

本仓库在保留本地定制工作流的基础上，同步合入了官方 `v0.4.4` 的核心记忆与宿主增强能力（面向日常常用宿主，未引入 Factory Droid 与 Trae）：

### 本地定制能力

本次融合沿用一份 v1 任务原件，按会话选择任务。普通 Markdown 计划原位只读。实施权限、步骤进度与会话选择分别核对，升级时保留旧文件。

运行 `mini-trellis status` 查看当前任务、未通过的检查、近 30 天的任务统计和最近的 Hook 记录。运行 `mini-trellis mem check` 查看需要核对的知识文档。两个命令都只读，不扫描会话历史。[任务依赖与复核](docs/using_CN.md)支持在创建时指定前置步骤和需要跟踪的文件。

- **轻量 `task` 任务与实施权限门禁**：内置 `mini-trellis task` 跟踪多步骤进度、核验项、局部暂停（`step-pause`）、方向采纳（`adopt`）以及明确的实施授权边界。
- **限定目录的文档检索与混合召回**：支持 `mini-trellis mem docs "<query>" --path <path>` 精准检索当前项目文档；`mini-trellis mem recall` 保留默认 `"all"` 文档 + 对话混合检索。
- **克制的压缩恢复策略**：上下文压缩（compact）后仅复用摘要与当前选中任务状态，不强制触发无理由的历史重放或技能重载。

### 同步自官方 `v0.4.4` 的增强
- **中文分词检索与多段落证据回读**：增强中文词法切分与相关性评分、文档证据多段落回读、有界文档扫描深度以及 `add_session.py --content-file` 严格校验。
- **多宿主隔离与 `.trellis/index.md` 知识目录**：隔离 Claude Code / Codex / ZCode / Cursor / Antigravity 之间继承的环境变量与会话身份；支持在 4,000 字符完整块预算内按 `.trellis/index.md` 进行启动导航。
- **完整的 Google Antigravity 支持**：
  - **原生本地历史读取**：支持 `mem list / search / context / recall --platform antigravity`，含多工作区聚合与 `--include-children` 子会话合并。
  - **`PreInvocation` 压缩检查点接力**：在分片写入、日志轮转与并发调用下，每个新尾部检查点只精准投递一次压缩恢复上下文。
  - **旧版钩子无损升级**：`mini-trellis refresh` 可将旧版仅含 `SessionStart` 的 `.agents/hooks.json` 无损升级为 `SessionStart` + `PreInvocation`，保留自定义启动命令（含带空格引号 `uv` 路径）、`enabled` 状态及其他 hook 组。

![项目中的约定、调研和验证记录，如何在后续会话中复用](docs/assets/knowledge-zh.svg)

---

## 核心能力速览

| 能力 | 用法 |
| --- | --- |
| **保存项目知识** | 在已有 `README`、`docs/`、`.trellis/spec/` 与 `.trellis/research/` 中维护约定与结论，并用日志记录主题链接。 |
| **启动知识目录** | 在 `.trellis/index.md` 中使用 `- repo/relative/path.md — 何时阅读` 维护精简导航目录。 |
| **文档与历史检索** | `mini-trellis mem docs "<query>" [--path <dir>]` 查项目文档；`mem search` 查对话；`mem recall` 混合检索；`mem read "<ref>"` 按需展开摘录。 |
| **分步骤任务跟进** | `mini-trellis task` 记录范围、步骤、核验与实施授权，详见[日常使用](docs/using_CN.md)。 |
| **整理历史会话** | 通过内置 `mini-trellis-session-insight` 技能将选定会话或文本导出整理回现有项目文档。 |
| **安全升级与体检** | `mini-trellis refresh [--dry-run]` 安全刷新受管脚本、技能与钩子；`mini-trellis doctor` 诊断配置与钩子运行状态。 |

---

## 从源码安装

环境要求：**Node.js ≥ 18.17**、**pnpm ≥ 10**、**Python ≥ 3.9**、**Git**。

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
# -> 0.5.0-local
```

> 后续拉取更新后只需在仓库根目录重新执行 `pnpm build`，全局链接的 `mini-trellis` 会自动生效。

---

## 快速开始

在目标项目根目录初始化：

```bash
# 按需组合日常使用的宿主参数
mini-trellis init -u your-name --claude --codex --antigravity
mini-trellis doctor
```

升级已有项目中的受管技能、钩子与脚本：

```bash
mini-trellis refresh --dry-run
mini-trellis refresh
mini-trellis doctor
```

常用手动检索命令：

```bash
# 检索当前项目文档（可按目录限定范围）
mini-trellis mem docs "回调 幂等" --path docs/

# 混合检索项目文档与本地历史对话
mini-trellis mem recall "deadlock"

# 读取 Antigravity 原生本地会话（含子会话）
mini-trellis mem list --platform antigravity
mini-trellis mem search "compact" --platform antigravity --include-children

# 仅在摘录缺少上下文时展开真实 ref
mini-trellis mem read "<ref-from-recall>"
```

---

## 支持的 Agent 宿主

| 宿主工具 | 初始化参数 | 钩子 / 技能入口 | 原生本地历史读取（`mem`） |
| --- | --- | --- | --- |
| **Claude Code** | `--claude` | `SessionStart` 钩子 + 技能/命令 | 支持（`--platform claude`） |
| **Codex** | `--codex` | `SessionStart` 钩子 + 技能 | 支持（`--platform codex`） |
| **Google Antigravity** | `--antigravity` | `SessionStart` + `PreInvocation` 钩子 + `.agents/skills` | 支持（`--platform antigravity`、`--include-children`） |
| **ZCode** | `--zcode` | `SessionStart` 钩子 + `.agents/skills` | 手动导出文本（项目文档走 `mem recall`） |
| **DeepSeek Harness (DSH)** | `--dsh` | `.dsh/skills` | 手动导出文本（项目文档走 `mem recall`） |
| **OpenCode V1 / V2** | `--opencode` | 插件入口 + 技能/命令 | V1 原生支持（`--platform opencode`、`--include-children`）；V2 手动导出 |
| **Pi / OMP** | `--pi` / `--omp` | 扩展入口 + 技能/提示词 | Pi 原生支持（`--platform pi`） |
| **Cursor / CodeBuddy / Kiro** | `--cursor` / `--codebuddy` / `--kiro` | 宿主钩子 + 技能 | 手动导出文本（项目文档走 `mem recall`） |

更多宿主配置与命令参数详见 [Agent 配置](docs/agents_CN.md) 与 [命令参考](docs/commands_CN.md)。

---

## 开发与验证

```bash
pnpm build       # 构建 packages/core 与 packages/cli（并同步复制模板到 dist/）
pnpm typecheck   # core 与 cli 类型检查
pnpm lint        # ESLint 检查
pnpm test        # 运行 core 与 cli 全量 Vitest 测试
```

> **Windows 说明**：在未开启符号链接特权的 Windows 环境下，`packages/core` 中有 5 条依赖 POSIX `chmod(0)` / 文件符号链接的既有测试需要在 Linux/WSL 下运行；在 Linux/WSL 环境下全量测试全部通过（`808 passed, 0 failed`）。

---

## 仓库结构

- [`packages/core`](packages/core/) — `mini-trellis-core`：本地文档检索、中文词法评分、多平台会话适配器（Claude / Codex / OpenCode / Pi / Antigravity）与 `recall` / `read` 核心 API。
- [`packages/cli`](packages/cli/) — `mini-trellis` 的 CLI 命令（`init`、`refresh`、`doctor`、`status`、`mem`、`task`、`migrate`、`uninstall`）、各宿主配置器、Python 共享钩子与内置技能。
- [`docs/`](docs/index_CN.md) — 使用指南、命令文档、迁移说明与评测数据。

---

## 致谢与许可

本项目派生自 [Tiger-zzZ/mini-trellis](https://github.com/Tiger-zzZ/mini-trellis)（原作者 Mindfold LLC / Tiger-zzZ）。

采用 [AGPL-3.0-only](LICENSE) 开源许可，版权声明见 [COPYRIGHT](COPYRIGHT)。
