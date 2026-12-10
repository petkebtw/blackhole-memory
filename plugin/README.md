# blackhole-memory (plugin)

Persistent memory for Claude Code: recall past sessions, find code with `where` instead of reading whole files, delegate bulk work to other agent CLIs, and track open items. It ships an MCP server named `blackhole`, hooks, three skills, a `/blackhole` command and two agents. Session notes live in a local markdown vault.

Install and full documentation: see the [repository README](../README.md).

## Agent activity and the `shot` tool

- Every MCP tool call, and every Read/Edit/Write on a vault file (hook `hooks/log-tool.py`), appends one JSON line to `~/.local/state/bh-sync/agent-activity.jsonl` (`{ts, agent, tool, summary, paths}`; trimmed to the last 500 lines once it passes 2000). The Obsidian map plugin tails it and shows a notice, a status bar item and a list of recent events. Turn the notices off with the setting "Show agent notifications". Override the path with `BH_ACTIVITY_LOG`.
- `BH_VAULT` picks the vault (`SB_VAULT` still works as an alias). Default: `~/.local/share/blackhole-memory/vault`.
- `shot` takes screenshots and marks them up. The reply is one line, with no image bytes unless `view` is set. Coordinates are percent, 0-100.
  - `shot {}` or `{of:"window"|"region", box:"x,y,w,h", note:"Notes/a.md", max:1280}` captures into `Screenshots/` and embeds the image under `## Screenshots`.
  - `{marks:["b 10 10 20 5 label","a 5 5 40 40","p 30 30","t 50 50 hi","find:Save #ff0000"], view:true}` adds marks while capturing. `view` returns a gridded thumbnail.
  - `{act:"mark", img:"Screenshots/x.jpg", marks:[...]}` adds marks to an existing image. `find:` boxes OCR matches and needs tesseract.
  - `{act:"list", img}` and `{act:"clear", img, id?}` manage the marks, stored in `<image>.annotations.json`.
