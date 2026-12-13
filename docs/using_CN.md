# 日常使用

需要历史决定时查阅资料，得到可复用结论后记录下来。下面以一次回调修复为例，说明如何从检索走到后续复用。

## 先留下第一条有用知识

| 起点 | 第一条有用知识 |
| --- | --- |
| 空项目 | 从讨论确认一条真实约定再保存；工具指南不算项目规则。 |
| 已有代码和文档 | 更新原本说明该行为的 README、指南或主题；已实现的说法要核对代码。 |
| 已有会话 | 选定要[整理的会话或文本导出](history_CN.md)，保留纠正和来源链接。 |
| Trellis 或其他工具 | 适用时按[迁移说明](migration_CN.md)接入，继续维护原有知识文件。 |

保存后沿实际主题和日志链接回读。记录成功只表示笔记已保存，开发和测试结果仍以实际工作为准。已有文档沿用原语言，新笔记跟随讨论或指定语言。

## 查找已有约定

```bash
mini-trellis mem docs "回调 幂等"
```

阅读来源及适用条件。摘录缺少上下文时，展开返回的引用：

```bash
mini-trellis mem read "<ref-from-recall>"
```

没有命中时，继续核对当前代码和相关文档。[检索指南](recall_CN.md)介绍了来源范围和告警含义。

## 修改并验证

沿用项目的开发工具完成修复，留下测试结果和后续改动需要遵守的新结论。例如：重复回调返回第一次的结果，并已增加覆盖重复投递的回归测试。

## 保存结论

```text
把确认的幂等规则更新到已有回调规范。
在研究笔记里补充放弃的方案及原因。
使用 mini-trellis-remember，记录修改文件、验证结果和主题链接。
```

检查实际主题文件和日志：主题正文保存当前说明，日志记录本次修改与验证。新安装默认由你决定何时进行 Git 提交。

## 维护项目现状

更新已有 README、docs 页面或 spec 中相关的章节。已实现行为以当前代码或测试为依据，已确认的后续工作单独标明。沿用文件原有语言，改名时同步修改受影响的路径和符号引用。

排版和改名可以按普通文档修改处理；新增值得复用的知识时，再留下开发日志。详见[编写与更新知识](writing-notes_CN.md)。

## 在新会话中继续使用

```text
在 policy.py 实现 attempt_limit(failure_kind, upstream_idempotent)，
返回回调允许的总尝试次数，并增加基本测试。
```

在新会话直接提出开发需求。检查实际实现：对应 README 示例，幂等 transient 失败最多 2 次，其他情况 1 次。若 Agent 漏掉条件，先核对来源和读取过程，再判断需要修正什么。

之后确认仅将幂等 transient 失败改为总共 4 次，其他情况保持 1 次。更新同一主题，保留原决定的日志链接，再到新会话提出开发需求。普通拼写修正和未确认想法无需新增知识记录。


## 分步骤工作与中途改方向

任务管理内置在 CLI 中，直接沿用现有 Agent 接入，不需要另加载 Taskmaster。仅在需要多步修改并持续跟进时创建任务。业务要求仍以原业务文档为准；任务文件只保存目标、范围、引用、完成条件、步骤和实际检查结果。

`task create` 默认只允许检查。已有明确实施授权时加 `--implement`，或运行 `task permission <id> implement`。这些命令记录已有授权，不能替用户作出决定。`pause` 暂停整个任务。此时用户只说“继续之前的任务”，助手应汇报当前状态，等用户明确要求解除暂停。`step-pause <id> <步骤号>` 只暂停指定步骤，只有不依赖这些步骤的工作可以继续。`resume` 和 `step-resume` 不会扩大实施权限。

讨论新想法时不改业务要求。尚未采用的想法只保存在会话摘要，明确标注“尚未采用”。如果用户说效果不好，先查明差距并讨论修正方式；不能自行把建议当成已采用。明确说“采用这个方案”等才更新要求，含糊的“继续”需要结合当前讨论判断。

采用新方向时，先更新业务文档及仍在使用且受影响的文档，保留归档。用 `task snapshot <id>` 一次取得 `revision` 和 `markdown`。将 Markdown 内容另存为临时提案，保持原有步骤标题和顺序，只能在末尾追加步骤。每个新增或受影响的步骤都要列入 `--affected`。使用快照中的摘要提交提案。

```bash
mini-trellis task adopt <id> --base <revision> --from revised-task.md --reason "用户已采用的具体决定" --affected 1,2
```

新版本保持原任务 ID 和文件结构；`--affected` 填新版本中受影响的步骤号。程序在同一文件的 History 保存旧要求，清除受影响步骤的旧检查结果，并将任务设为暂停、只允许检查。业务文档更新由 Agent 完成，该命令不会自动理解或修改引用文件。用户已明确同时授权实施时，记录授权并恢复；否则更新记录后等待。已有代码先保留，实施获准后再决定复用或替换。

长时间核验前用 `task revision <id>` 保存原件摘要，提交 `step-complete`、`step-fail` 或 `complete` 时加 `--base <摘要>`。摘要包含历史记录。发生冲突时先重读范围和权限，再判断哪些结果仍有效。不要直接换上新摘要覆盖别人的决定。

`step-complete --passed --result "实际检查结果"` 是检查记录，不会代为运行测试。失败使用 `step-fail`；重试后仍保留旧失败记录。全部步骤通过后，使用 `task complete <id> --result "完成条件的核对结果"`。恢复只输出当前任务的短摘要，`show` 默认省略 History，只有 `show --history` 才展开旧记录。不要在 journal 或另一套任务文件中重复维护进度。

### 步骤依赖、文件变化与续接

```bash
mini-trellis task create --title verify-docs --goal "核对文档" --scope "docs/" --reference docs/contract.md --done "示例符合契约" --step "核对契约" --check "核实条款" --step "核对示例" --check "逐项比对" --depends 2=1 --watch 1=docs/contract.md
mini-trellis task context verify-docs
mini-trellis status
```

只有明确声明的前置步骤才会阻止执行。`--depends 3=1,2` 要求第 1、2 步已通过，编号必须早于第 3 步。修改要求时，`adopt` 会沿依赖关系清除失效结果，独立步骤保留。未声明依赖的旧任务仍可使用。若计划需要新增跟踪字段，请先刷新参与协作的客户端，早期读取器无法识别扩展字段。

`--watch 步骤号=项目相对路径` 可重复使用，每个任务最多跟踪 32 个文件，每个文件不超过 4 MiB，使用普通文件和正斜杠。记录通过结果时才计算内容摘要。文件后来改变、缺失或无法读取时，`task context` 和 `status` 会显示需要重验的步骤，拒绝直接完成任务。查看不会改写任务。重新开始检查时，受影响的结果会失效，旧证据仍可查阅。已完成的任务保留历史结果。普通 `--reference` 只提供线索和检索优先级。

在会话标识明确的 Codex、Claude Code 或 Antigravity 中使用 `step-start` 后，本地运行目录会保存本次核验开始时的任务摘要和各字段摘要。同一会话提交该步结果时，默认校验该版本，发生冲突时可指出权限、范围等变动字段。跨会话、普通终端或长时间检查请显式传 `--base`。遇到冲突时检查原件和变动，确认依据仍有效后再提交。遇到残留锁先用 `doctor` 核对进程与写入状态。

### 恢复提示

在启动客户端的环境里设置 `MINI_TRELLIS_PROMPT`。`compact` 优先展示任务事实，`standard` 为默认值，`enhanced` 在空间允许时补充工具和命令引导。用 `MINI_TRELLIS_TASK_BUDGET` 设置任务块的字符预算，范围为 450–1600。默认精简模式 600，其他模式 850。整个 Hook 仍受宿主限制。权限、暂停、失败、依赖和当前检查优先保留，必要内容超限时提示停下并查看原件。

## 更多指南

<a id="opencode-v1-与-v2"></a>
[OpenCode V1 与 V2 配置](agents_CN.md#opencode)

<a id="codebuddy-cli-与-ide"></a>
[CodeBuddy CLI 与 IDE 配置](agents_CN.md#codebuddy)

<a id="pi-and-omp"></a>
[Pi / OMP 配置](agents_CN.md#pi-and-omp)

<a id="kiro"></a>
[Kiro 配置](agents_CN.md#kiro)

[Antigravity 配置](agents_CN.md#antigravity)

<a id="升级与刷新"></a>
[升级与刷新](upgrade_CN.md)

<a id="zcode-zai"></a>
[ZCode 配置](agents_CN.md#zcode)

<a id="在-cursor-里"></a>
[Cursor 配置](agents_CN.md#cursor)

<a id="把选定历史整理成项目知识"></a>
<a id="把选定聊天整理成项目知识"></a>
[整理选定历史](history_CN.md)

<a id="compact-之后怎么定位"></a>
[compact 后找回上下文](recall_CN.md#compact)

<a id="排障"></a>
[故障排查](troubleshooting_CN.md)
