# 命令与技能

项目命令在仓库根目录执行。`mini-trellis --help`、`<命令> --help` 和 `mini-trellis mem help` 显示当前安装版本的帮助。

## 项目命令

| 命令 | 用途 | 参数 |
| --- | --- | --- |
| `init` | 创建项目知识目录与 Agent 集成文件 | `-u, --user <name>`、平台参数或 `--t3-discussion`、`-y`、`-f`、`-s` |
| `migrate` | 转换 Trellis 安装 | `--dry-run`、`-y`、`--opencode-version <version>` |
| `upgrade` | 更新全局 CLI，并刷新当前已初始化项目 | `--dry-run`、`--tag <标签或版本>` |
| `refresh` | 更新受管项目文件 | `--dry-run`、`--json`、平台参数或 `--t3-discussion`、`--opencode-version <version>` |
| `doctor` | 检查配置、文件和最近观察到的 Hook 结果 | `--json` |
| `status` | 只读查看当前选择、任务与知识统计、各宿主最近的 Hook 状态 | `--json` |
| `platforms` | 列出已配置的 Agent | `--json` |
| `task` | 创建和续接需要多步跟进的任务 | `create`、`list`、`find`、`context`、`show`、`select`、`pause`、`resume`、`permission`、步骤检查、`complete` |
| `uninstall` | 删除项目集成与整个 `.trellis/` | `--dry-run`、`-y` |

init 和 refresh 接受 `--claude`、`--codex`、`--cursor`、`--opencode`、`--pi`、`--omp`、`--kiro`、`--dsh`、`--codebuddy`、`--zcode` 和 `--antigravity`，或单独指定 `--t3-discussion` 轻量讨论室模式。OpenCode 还可选 `--opencode-version 1|2`。`--t3-discussion` 与经典宿主参数互斥：免 Python、不装任何 Hook/任务/日志，生成通用 `AGENTS.md`、`docs/{README.md,specs,reports,archive}`、`.agents/skills/mini-trellis-t3-spec-sync/SKILL.md`，并在空非 Git 目录或 0 提交仓库中隔离创建仅含 T3 脚手架的首次 Git 提交；该模式下禁用 `task`。

init 的 `-y` 接受默认选项，`-s` 跳过已有文件，`-f` 覆盖已有文件。添加集成时建议使用普通 init 并检查提示。refresh 直接更新常规受管文件；需要覆盖确认时，列出文件并统一询问 `[y/N]`。详见[升级与刷新](upgrade_CN.md)。

`task` 适用于需要分步骤修改文件并持续跟进的工作。讨论、只读检查和小改动无需创建任务。记录保存在 `.trellis/tasks/<任务名>.md`。`context` 显示当前任务、权限、步骤状态和所需检查。进行中的任务只剩最后一步或所有步骤已通过时，摘要还会列出完成条件。条件过长时请查看原件。

```bash
mini-trellis task create --title "callback-retry-adjustment" --goal "按契约实现重试规则" --scope "src/ 和相关测试" --reference docs/业务契约.md --done "相关测试通过" --step "核对现状" --check "代码与契约逐项核对" --step "实现并验证" --check "运行相关测试并确认通过"
mini-trellis task context
mini-trellis task step-start callback-retry-adjustment 1
mini-trellis task step-complete callback-retry-adjustment 1 --result "代码和契约已核对" --passed
```

创建默认只允许检查。已有明确实施授权时使用 `--implement`。会话身份明确时，创建后自动选中。`permission` 单独保存“只允许检查”或“允许实施”，仅在你明确授权后改成 `implement`。没有当前任务或状态不明确时，先用 `task list` 查看并由你指定。任务完成后保留记录，但不再自动恢复。

`create --check` 定义每步要检查什么。`task context` 中的 `Step status` 显示当前步骤状态。先用 `step-start` 进入 `in_progress`，再记录实际结果。通过时用 `step-complete <ID> <步骤号> --result "核验依据" --passed`，失败时用 `step-fail <ID> <步骤号> --result "失败原因"`。检查尚未执行时，说明阻碍并保留当前状态。

恢复会话后，以本轮可用工具为准。无法执行命令时，直接说明已知结果和待核实项。如果终端已经恢复，助手仍沿用之前的判断，可以明确告诉它“本轮已恢复 Bash。只执行 `mini-trellis task context` 和 `mini-trellis task step-complete --help`，核对当前步骤和参数，不写入进度。”项目有专用 CLI 入口时，两条命令都使用该入口。

局部暂停、采用新方向和恢复权限的用法见[日常使用](using_CN.md#分步骤工作与中途改方向)。`task show` 默认省略历史，`--history` 才包含历史；`task complete` 要求 `--result` 说明完成条件的核对结果。

## 找到原件并继续

`mini-trellis doctor --json` 的 `task-binding` 区分会话绑定（`bound`）、显式文件（`explicit-file`）、尚未选择（`unbound`）、缺少唯一会话标识（`no-session`）与无法核实（`unverified`）。查看 `task-recovery` 核对路径，按 `hint` 排查。各平台的 `runtime` 给出最近一次运行状态、时间和字符数。共享 Hook 去重时可能输出 0 字符，`lastInjection` 保留上次非空输出的时间和大小。模型是否收到内容仍需在客户端确认。

`mini-trellis status` 只汇总本项目的现有记录。近 30 天按任务的创建时间和已完成任务的最后更新时间计算。暂停步骤单独计数。日志按 journal 文件数统计。Hook 状态只反映最近一次本地运行。未选中时不自动绑定。若有无法读取的材料，JSON 中的 `incomplete` 为真，并列出 `warnings`。

创建任务时可重复指定 `--depends 3=1,2` 和 `--watch 1=docs/contract.md`。详见[日常使用](using_CN.md)。`doctor` 显示发现的任务锁及可用的进程信息，不自动清锁。

`mini-trellis task find [目标]` 分别列出受管任务和 `.trellis/work/` 中的 Markdown 计划。每批最多 100 项，有 `next_offset` 时用 `--offset <数值>` 继续。普通计划只在路径和首行匹配目标，分组目录只列 `task_plan.md`。结果中的 `issues` 表示尚未核实的文件。只问进度时用 `task context <ID或路径>` 查看，不会改选任务。

Claude Code、Codex 和 Antigravity 分别使用 `CLAUDE_CODE_SESSION_ID`、`CODEX_THREAD_ID` 和 `ANTIGRAVITY_CONVERSATION_ID`。只有一个可靠标识时，`task select <ID或路径>` 将相对路径绑定到本工作区的本次会话。`task unselect <ID或路径>` 只解除仍匹配的绑定。`clear` 保留选择但不注入任务。缺少标识或标识冲突时，请显式指定 ID 或路径。[AGY 的模型命令与手动终端](agents_CN.md#antigravity)可能收到不同的会话信息。未绑定的 AGY 会话和其他使用共享 Hook、OpenCode 或 Pi 读取器的接入，也可在当前进程通过 `MINI_TRELLIS_TASK_FILE` 指定本项目受管任务的绝对路径。

普通 Markdown 只提供只读预览。预览不完整时打开原件核对暂停条件。只有受管任务保存实施权限。

**卸载会删除 `.trellis/` 中的全部知识，包括规范、调研、任务、计划和日志。** 请先备份，再检查 `uninstall --dry-run`。详见[升级与卸载](upgrade_CN.md)。

## 记忆命令

`mini-trellis mem check [--path 相对路径] [--hygiene] [--json]` 只读检查本地文档。加上 `--hygiene`（`t3-discussion` 模式自动启用）可额外检出超长活跃文档、滞留在 `docs/specs/` 下的废弃/旧版规范与相对目录断链。[检索与召回](recall_CN.md)解释状态、重复文档、断链和待复核规则。

| 命令 | 读取内容 | 典型用途 |
| --- | --- | --- |
| `mem docs "查询" --path <路径>` | 指定范围内的项目文档，排除 archive/legacy、journal 和任务记录 | 先查当前文件，不读取对话 |
| `mem recall "查询" --source docs` | 包含旧资料和日志的项目文档 | 追溯旧规则 |
| `mem recall "查询" --source history` | 仅项目对话，禁止 `--path` | 追溯原话 |
| `mem recall "查询"` | 项目文档与本地对话 | 查找决定或规则 |
| `mem read "ref" ["ref" ...]` | recall 引用指向的来源 | 展开一条或多条摘录 |
| `mem list` | 本地会话信息 | 选择会话 |
| `mem search "关键词"` | 本地对话正文 | 查找讨论 |
| `mem context <会话-id>` | 选定会话的轮次 | 阅读有限长度摘录 |
| `mem extract <会话-id>` | 整理后的对话 | 完整检查或导出会话 |
| `mem projects` | 已发现的本地项目 | 查找项目路径 |

<a id="mem-options"></a>
## 记忆命令参数

| 参数 | 适用命令 | 含义与默认值 |
| --- | --- | --- |
| `--path <path>` | docs、recall | 只查指定项目内文档路径，不扩展链接；recall 仍查对话 |
| `--cwd <path>` | docs、recall、read、list、search、context、extract | 选择项目，默认当前工作目录 |
| `--platform <name>` | recall、会话命令 | `claude`、`codex`、`opencode`、`pi`、`omp`、`antigravity` 或 `all`，默认 all |
| `--global` | list、search、context、extract | 包含所有项目；recall 不接受该参数 |
| `--source <kind>` | recall | `docs`、`history` 或 `all`，默认 all |
| `--continue <next>` | recall、read | 使用上次返回的游标续读下一页召回结果或同一文档剩余正文 |
| `--successor` | read | 直接打开单条已替代文档引用对应的最新有效替代规范 |
| `--hygiene` | check | 开启文档卫生规则（超长活跃文档、`docs/specs/` 旧规范、目录链接；`t3-discussion` 自动开启） |
| `--since`、`--until` | 会话筛选 | 包含边界的日期范围，格式 `YYYY-MM-DD` |
| `--limit N` | recall、list、search、projects | 默认分别为 3、50、50、30 |
| `--grep "词项"` | context、extract | 按词项筛选轮次，多个词使用 AND |
| `--turns N` | context | 返回的命中轮次，默认 3 |
| `--around N` | context | 每条命中的相邻轮次，默认 1 |
| `--max-chars N` | recall、read、context | 输出预算，默认 3000 / 4000 / 6000 |
| `--include-children` | search、context | 将 OpenCode V1、Oh My Pi 或 Antigravity 子会话合入父会话 |
| `--phase <name>` | extract | `brainstorm`、`implement` 或 `all`，默认 all |
| `--json` | 除 help 外的全部记忆命令 | 输出机器可读 JSON |

recall 的平台参数只筛选对话来源，项目文档仍参与检索。日期参数用于会话命令，不筛选统一召回结果。read 读取选定项目中的引用。extract 不限制输出大小，也不使用 `--max-chars`。

```bash
mini-trellis mem recall "回调 重试" --limit 5 --max-chars 5000
mini-trellis mem list --platform codex --json --limit 10
mini-trellis mem context <完整会话-id> --platform codex --grep "重试" --turns 3
mini-trellis mem search "回调" --cwd /path/to/project
```

<a id="skills"></a>
## Agent 技能

这些是在编程 Agent 中使用的技能入口。

| 技能 | 用途 |
| --- | --- |
| `mini-trellis-plan` | 澄清范围、复用原计划并写明可验证的完成条件 |
| `mini-trellis-task` | 只读盘点进度，按授权继续和核验证据 |
| `mini-trellis-remember` | 更新已有主题，按需记录日志 |
| `mini-trellis-update-spec` | 维护长期项目约定 |
| `mini-trellis-session-insight` | 将选定对话或文本导出整理成项目文档 |
| `mini-trellis-t3-spec-sync` | T3 讨论室模式手动阶段收尾清单：同步 `docs/specs/`、归档已完成报告与旧规范至 `docs/archive/` 并执行 `mem check` |

| Agent | 记录入口 |
| --- | --- |
| Claude Code / OpenCode | `/mini-trellis:remember` |
| Codex / ZCode | `$mini-trellis-remember` 或同名技能 |
| Pi / OMP / Kiro / Antigravity | `/mini-trellis-remember` |
| Cursor / DeepSeek Harness | `mini-trellis-remember` 技能 |
| CodeBuddy | 同名技能；CLI 也支持 `/mini-trellis:remember` |

其他技能可以在请求中按名称指定。各平台配置见 [Agent 配置](agents_CN.md)。
