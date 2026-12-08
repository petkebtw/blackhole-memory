---
description: Brain control. /brain search <q> | open | sync | map | where <q> | why <thing>
argument-hint: search <q> | open | sync | map | where <q> | why <thing>
allowed-tools: Bash(python3 ${CLAUDE_PLUGIN_ROOT}/scripts/brain.py:*), mcp__brain__*
---

Run the subcommand in `$ARGUMENTS`. Prefer the matching `brain` MCP tool.

- `search <q>`: `recall_search`, then `recall_get` on the best hit. Show one short digest.
- `open`: `open_items`. Show top 5.
- `sync`: `sync`. Report the count.
- `map`: run `python3 ${CLAUDE_PLUGIN_ROOT}/scripts/brain.py map` in the background and give the viewer URL (http://127.0.0.1:37778).
- `where <q>` / `why <thing>`: matching tool.
- no args: show `open_items` top 3 plus this list of subcommands.

Output: short, no recap.
