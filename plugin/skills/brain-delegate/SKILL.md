---
name: brain-delegate
description: Use for repo-wide search, summarizing files or logs over 300 lines, boilerplate, or first-pass review. Routes bounded mechanical work to other agent CLIs so file contents stay out of context.
---

# brain-delegate

Call the `delegate` MCP tool. It returns only the final answer.

| agent | use for |
|---|---|
| `deepseek` | free, default: repo-wide search, big file/log summary, boilerplate, first-pass review |
| `agy` | research, long-context reading |
| `codex` | second opinion, review, isolated edits (`write: true`). Check it is not rate-limited. |

Rules:
- `deepseek` and `agy` only run when the user has set `BRAIN_DELEGATE_TRUST=1` (they cannot be forced read-only). If the tool refuses, tell the user once and fall back to `codex` or do the work inline.
- Do inline only when the answer needs under 3 tool calls.
- Keep on Claude: design decisions, tricky debugging, anything touching secrets. Never put secrets in the task.
- Default is read-only. Set `write: true` only for a named file set, then read the diff before keeping it.
- Verify delegated results before relying on them.
