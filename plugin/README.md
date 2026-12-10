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

## Save before the limit, and game-aware delegation

- **Limit save.** The statusline tap watches usage. At 85% (five-hour) or 92% (seven-day) it summarizes every session that ticked in the last 12 h and changed since its last summary, once per limit window (keyed by the reset time in `<state>/limit-saves.json`), in a detached process. Log line: `usage 91% -> saving N sessions`. Env: `BH_FIVE_HOUR_AT`, `BH_SEVEN_DAY_AT`, `BH_LIVE_MAX_AGE` (seconds). Test: `python3 engine/tests/test_limit_save.py`.
- **Summarizer.** bh-sync uses the local Ollama model when the router says the GPU has room and Ollama is up, otherwise Haiku (also the fallback if the local call fails). `BH_SUMMARIZER=haiku` turns local off.
- **`bh route`** prints one line, e.g. `gaming=yes vram=11.2/16.0GB local=no order=deepseek,agy,codex` (`--json` for the dict, `--selftest` for the mocked tests). Result is cached 10 s in `<state>/route.json`.
- **`delegate` agent `auto`** (the MCP default) follows that order and falls back down the list. The answer starts with a tag such as `[local]` or `[deepseek, gaming]`. When nothing can run it returns `[claude, do it yourself]` and the calling Claude does the task. deepseek and agy still need `BH_DELEGATE_TRUST=1`, writes still need `BH_ALLOW_WRITE=1`.
- Gaming means a game-like process (Steam `reaper`/`gamescope`/proton, wine `.exe`, lutris, heroic, retroarch, Minecraft java) or a non-model graphics process over 2 GB of VRAM. Local is allowed when not gaming, or when VRAM used is under 35%.
- `~/.config/blackhole-memory/rules.json` keys: `game_procs` (extra regexes for the process check), `codex_exhausted` (`true`, or a `"YYYY-MM-DD"` date until which codex is skipped; `BH_CODEX_EXHAUSTED=1` also works). Testing: `BH_ROUTE_FORCE=local|cloud`, `BH_ROUTE_CACHE_S=0`.

## bh-local auto mode

- By default `bh-local` asks before every shell command. Auto mode runs safe commands without asking and still shows the Yes/No menu (No selected) for risky ones, with the reason in the header (`needs ok: sudo: privilege escalation`).
- Turn it on with Shift+Tab (toggles ask and auto), `/auto` and `/ask`, `bh-local --auto`, or `BH_LOCAL_AUTO=1`. The footer shows `auto-approve on (shift+tab)`. Nothing is saved between runs.
- Auto-approved commands print as a dim `auto: <command>` line before their output. Auto mode does nothing in a `--read-only` chat, because shell commands stay off there.
- Risky means: sudo/doas/su, `rm -r/-f` or globs, dd/mkfs/shred, `chmod -R`, git push / reset --hard / clean -f / checkout -- / branch -D, package installs, systemctl, kill, `curl | sh`, eval, secrets (`~/.ssh`, `.env`, tokens), command substitution or variables, and any path that resolves outside the working folder (`..`, absolute paths) other than the vault and `/tmp`. A command that does not parse also asks.
- The built-in rules are data at the top of `engine/local_chat.py` (`RISKY RULES`). Add your own in `~/.config/blackhole-memory/rules.json`: `bh_local_risky` (regexes searched in the command, always ask) and `bh_local_safe` (regexes that must match the whole command; ignored for chains with `;`, `&`, `|`).
- Tests: `~/.local/share/blackhole-memory/venv/bin/python plugin/engine/tests/test_risky.py`.
