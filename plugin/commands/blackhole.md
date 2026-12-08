---
description: Memory control. /blackhole search <q> | open | sync | stats | map | where <q> | why <thing>
argument-hint: search <q> | open | sync | stats | map | where <q> | why <thing>
allowed-tools: Bash(python3 ${CLAUDE_PLUGIN_ROOT}/scripts/bh.py:*), mcp__plugin_blackhole-memory_blackhole__*
---

Run the subcommand in `$ARGUMENTS`. Prefer the matching `blackhole` MCP tool.

- `search <q>`: `recall_search`, then `recall_get` on the best hit. Show one short digest.
- `open`: `open_items`. Show top 5.
- `sync`: `sync`. Report the count.
- `stats`: run `python3 ${CLAUDE_PLUGIN_ROOT}/scripts/bh.py recall stats` and show the output as is.
- `map`: run `python3 ${CLAUDE_PLUGIN_ROOT}/scripts/bh.py map` in the background and give the viewer URL (http://127.0.0.1:37778).
- `where <q>` / `why <thing>`: matching tool.
- no args: show `open_items` top 3 plus this list of subcommands.

Output: short, no recap.
