# mini-trellis-core

The `mem` primitives behind the [mini-trellis](https://github.com/mosslynx/mini-trellis) CLI (forked from [Tiger-zzZ/mini-trellis](https://github.com/Tiger-zzZ/mini-trellis)): discover project Markdown, check document health and hygiene, recall relevant documents and local Claude Code / Codex (`.jsonl` & `.jsonl.zst`) / OpenCode V1 / Pi / Oh My Pi (OMP) / Google Antigravity conversations together, and read paginated source excerpts on demand. The CLI performs this retrieval against local files. A coding agent can include retrieved excerpts in requests to its configured model provider.

```ts
import { checkKnowledge, recallMem, readMemRefs } from "mini-trellis-core/mem";
```

AGPL-3.0-only. See `LICENSE` and `COPYRIGHT`.
