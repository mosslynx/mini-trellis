# 检索与召回

先读当前引用文件；缺少项目依据时使用 `mem docs`，可加 `--path` 限定文件或目录。它不读取对话，排除 archive/legacy、journal 和任务记录 目录。需要具体对话证据时使用 `search`、`list` 和 `context`。显式 `recall` 保留项目文档与对话混合搜索，包含归档。

`mem docs` 只查现行项目文档。`mem recall` 默认等同于 `--source all`，其中 `--path` 只限定文档，仍会搜索项目对话。`--source docs` 包含归档和日志。`--source history` 只查对话，不接受 `--path`。引用回读会重新核实原检索范围、项目归属和正文指纹。

## 检查项目知识

`mini-trellis mem check [--hygiene] --json` 只读核对当前项目文档。可加 `--path docs` 缩小范围。它检查相对 Markdown 文件链接、替代关系、重复正文、待确认方案和复核日期。开启 `--hygiene`（`t3-discussion` 模式默认启用）后，还会额外检出超长活跃文档（`oversized-doc`，超过 20 KB 或 400 行）、滞留在 `docs/specs/` 下的已废弃或旧版本规范（`deprecated-spec`）以及相对目录断链（支持嵌套括号）。检查不访问网络，不展开会话历史，不自动删除内容。不同文件中同名键的值不同会标为 `conflict-candidate`。请核实语义、适用范围和例外，普通段落中的矛盾仍需人工或 AI 审阅。

在可选的 Markdown 文首元数据中使用以下字段。

```yaml
---
status: active
review_by: 2027-06-01
---
```

`active` 表示当前规则，`proposed` 表示讨论中，`planned` 表示已确认待实施，`implemented` 表示已实施，`deprecated` 表示已废弃。已被替代的文档用 `superseded` 和项目相对路径 `superseded_by`。复核日期按 UTC 日历日计算，到期只提醒。扫描不完整时查看 `warnings`。

关键词与标识符匹配程度相同时，当前任务直接引用、项目规范和当前目录的资料获得优先级。待确认、待实施和废弃资料降低优先级但仍可检索。任务引用只参与排序，不扩大 `--path` 或允许检索的目录。

## 查找来源并展开

```bash
mini-trellis mem docs "回调 重试"
mini-trellis mem read "<ref-from-recall>"
```

`recall` 默认最多返回三条命中，标准输出预算为 3,000 字符，包含引用和状态。`read` 的整批输出预算为 4,000 字符。两者均可使用 `--max-chars`，`recall` 还支持 `--limit`。

以下是输出形态示例：

```text
[doc] .trellis/spec/backend/callbacks.md:1  § 回调重试  strong
  ref: <ref-from-recall>
  transient 失败总共最多尝试四次，包含首次。
```

使用时复制实际返回的 `ref`。引用包含来源位置，后续读取时可以提示来源已变化。仍有后续命中或未读完正文时，将返回的游标传给 `--continue <next>` 分页续读。标记为 `superseded` 的结果会指向替代笔记，使用 `mini-trellis mem read "<ref>" --successor` 可直接打开已校验的替代文档，见[决定变化后](writing-notes_CN.md#changed-decisions)。

<a id="sources"></a>
## 文档来源

| 位置 | 发现范围 |
| --- | --- |
| `.trellis/spec/`、`research/`、`workspace/` | Markdown，包括被 Git 忽略的项目知识 |
| 仓库根目录 | `README*.md`、`AGENTS.md`、`CLAUDE.md` |
| `docs/` 和 `doc/` | Markdown 与 MDX，按文本读取 |
| 相对 Markdown 链接 | 在仓库内进行一层有限扩展 |

普通文档遵循 `.gitignore`。`docs/archive/` 与 `doc/archive/` 会与 `.trellis/` 历史归档一并识别为归档资料。运行状态、脚本、疑似密钥文件和依赖/构建目录被排除。遇到无法读取的来源时会通过告警与 `incomplete` 标明。

本地对话读取支持 Claude Code、Codex（含 `.jsonl`、`.jsonl.zst` 与 `~/.codex/archived_sessions`）、OpenCode V1、Pi、Oh My Pi（OMP）与 Google Antigravity，平台差异见 [Agent 配置](agents_CN.md#capabilities)。

## 选择有效查询词

使用资料中出现的词或标识符，例如“回调 重试”、API 名称或文件名。宽泛查询效果不佳时，换成模块中更有辨识度的词。正文包含答案的现行笔记，可以排在主要依靠标题命中的归档笔记之前；查旧资料时仍可使用明确的路径或标识符。

## 定位一段对话

```bash
mini-trellis mem search "回调 重试" --platform claude
mini-trellis mem list --platform claude --json --limit 10
mini-trellis mem context <完整会话-id> --platform claude --grep "重试"
```

会话命令默认限定当前项目。使用 `--cwd /path/to/project` 选择其他项目，或在会话命令中用 `--global` 扩大范围。`recall` 始终按项目检索，不接受 `--global`。平台参数筛选对话来源，项目文档仍参与召回。

`mem projects` 列出已发现的项目路径。文本输出可能缩短会话 ID，查询上下文时从 JSON 结果复制完整 ID。ID 有歧义时，根据提示进一步限定项目和平台。

<a id="compact"></a>
## compact 之后

恢复后先沿用摘要与当前任务短状态。压缩本身不要求查历史、重读技能或新增记录。实施权限来自当前任务；不得从旧对话推测授权。尚未采用的想法留在摘要，不能混入当前业务要求。

只有具体事实缺失时才查对应来源。当前项目文件用 `mem docs "关键词" --path docs/相关文件.md`；确实需要旧对话证据时先选定会话，再使用 `mem context <完整会话-id> --platform codex --grep "具体关键词"`。未指定 `--grep` 的 context 仍可显式返回最近压缩边界前的有限轮次，但不会由恢复提示默认要求执行。

## 理解结果状态

- `truncated`：实际内容或命中数量超过返回条数或输出预算。
- `incomplete`：部分来源未能完整搜索。判断是否有记录前，先阅读告警。
- `session-history-missing` / `session-history-unreadable`：未找到选定历史，或文件无法读取。
- `opencode-v2-history-unsupported`：已跳过 V2 对话；项目文档和 V1 历史仍可检索。

接下来可查阅[命令参数](commands_CN.md#mem-options)或[故障排查](troubleshooting_CN.md)。
