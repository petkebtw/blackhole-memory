# blackhole-brain

A second brain for Claude Code. It remembers what you did in past sessions, finds code without dumping files into context, hands bulk work to cheaper models, and keeps track of what you left unfinished. One plugin, no config files to edit.

![Viewer tour: search a note, open items, graph](docs/media/viewer-tour.gif)

<sub>Recorded against the sample vault from `examples/`. [Full-quality video (mp4)](docs/media/viewer-tour.mp4).</sub>

## Install

You need the [Claude Code CLI](https://docs.claude.com/en/docs/claude-code), `python3` 3.9 or newer, and macOS, Linux or WSL.

```bash
curl -fsSL https://raw.githubusercontent.com/petkebtw/blackhole-brain/main/install.sh | bash
```

Restart Claude Code, then run `/brain open`.

Options (pass after `bash -s --` when piping):

| flag | what it does |
|---|---|
| *(none)* | the plugin, plus two companion plugins: `context-mode` and `context7` |
| `--minimal` | the plugin only |
| `--all` | everything above, plus `caveman` (a terse reply style) |
| `--demo` | also writes a sample vault so you can try it with no history |
| `--uninstall` | removes the plugin; your vault and state are kept |

Prefer doing it by hand?

```bash
claude plugin marketplace add petkebtw/blackhole-brain
claude plugin install blackhole-brain@blackhole
```

The companions are not required. The plugin works alone. They are there because they pair well: `context-mode` keeps large tool output out of the conversation and `context7` fetches current library docs.

## What you get

### Memory

When a session ends, a short note is written to a local vault (plain markdown): what happened, what was decided, what is still open. At the start of the next session and on each prompt, a small hook injects only the digests that match. The session-start map is about 250 tokens.

### Code lookup

`where` returns `file:line symbol` for a name or path, so the agent can read 40 lines instead of a whole file. A guard hook denies whole-file reads of files over 300 lines and points to `where`.

### Delegation

`delegate` sends bounded jobs (repo-wide search, summarizing a long log, boilerplate, first-pass review) to another agent CLI and returns only the final answer.

### Open items

Unresolved "Open:" lines from past sessions are tracked, auto-closed when later work resolves them, and shown on a board.

![Real output of the tools against the sample vault](docs/media/terminal.png)

## MCP tools (server name `brain`)

| tool | use |
|---|---|
| `recall_search`, `recall_get` | find past sessions, then read one digest |
| `where` | `file:line` for a symbol or path, run inside a git repo |
| `touched`, `why`, `related` | which sessions touched a file; history and neighbours of an entity |
| `open_items`, `item_done`, `item_drop`, `item_reopen` | the open-item tracker |
| `sync` | ingest new sessions now |
| `delegate` | offload a bounded job to `deepseek` (opencode), `agy` or `codex` |

## Also included

- Skills: `brain-recall`, `brain-delegate`, `brain-open-items`. They tell the agent when to use the tools.
- Command: `/brain` with `search`, `open`, `sync`, `map`, `where`, `why`.
- Agents: `brain-finder` (read-only locator, haiku) and `brain-delegator` (sonnet).
- Hooks: session start map, prompt recall, big-read guard, grep and delegate nudges, a pre-flight that surfaces past errors for the file you are about to edit, a tool log, pre-compact and session-end summaries.

## Look at your brain

`/brain map` starts a local viewer at `http://127.0.0.1:37778`: notes with search, an open-items board, and a graph of projects and topics. It binds to localhost only.

| Notes | Open items | Graph |
|---|---|---|
| ![](docs/media/viewer-notes.png) | ![](docs/media/viewer-board.png) | ![](docs/media/viewer-graph.png) |

Want a prettier view? The vault is plain Obsidian-style markdown with wikilinks, and it pairs with [second-brain-black-hole](https://github.com/williamwasen/second-brain-black-hole), an Obsidian plugin that renders a vault as a black hole map. That project is separate and not bundled here.

## Try it without history

```bash
python3 examples/make-demo-vault.py /tmp/demo
BRAIN_VAULT=/tmp/demo BRAIN_STATE=/tmp/demo/.state python3 plugin/scripts/brain.py recall search "cache"
```

Nine fictional sessions across three fictional projects. Every screenshot above comes from this vault.

## Cost and privacy

- Session summaries call Claude. At session end (and after about 55 minutes idle), the engine runs `claude -p --model haiku` with tools disabled to write the note. That uses your Claude usage. It backs off when your five-hour or seven-day usage gets high (`BRAIN_FIVE_HOUR_AT`, `BRAIN_SEVEN_DAY_AT`).
- Everything stays on your machine. The vault, the index and the logs are local files. The plugin makes no network calls of its own. The notes are generated from your session transcripts, so treat the vault as sensitive.
- The tool log redacts secrets. Bash commands logged to `events.db` have tokens, passwords, `Bearer` values and `user:pass@` credentials replaced with `[redacted]`. The state folder is created owner-only.
- `delegate` is off for `deepseek` and `agy` until you opt in. Neither can be forced read-only: I tested `opencode` and it wrote a file even without `--auto` and inside a read-only bubblewrap mount. Set `BRAIN_DELEGATE_TRUST=1` to accept that. `codex` runs in its own read-only sandbox and needs no opt-in.
- Edits through `delegate` need `BRAIN_ALLOW_WRITE=1` as well, and `cwd` must be inside the current project.
- Stored errors and corrections are redacted the same way as the tool log, and written owner-only.

## Configuration

All optional, set as environment variables.

| variable | default |
|---|---|
| `BRAIN_VAULT` | `~/.local/share/blackhole-brain/vault` |
| `BRAIN_STATE` | `~/.local/state/brain-sync` |
| `BRAIN_SYNC_DIR` | the bundled `plugin/engine` |
| `BRAIN_DELEGATE_TRUST` | unset (deepseek and agy refused) |
| `BRAIN_ALLOW_WRITE` | unset (delegate edits refused) |
| `BRAIN_IDLE_SECONDS` | `3300` |

Personal project routing (aliases, which project a session started in `~` belongs to) lives in an optional `~/.config/blackhole-brain/rules.json`, or the file named by `BRAIN_RULES`. The format is described at the top of `plugin/engine/brain_sync.py`. Without the file, sessions are filed under the folder they started in.

`delegate` needs at least one of `opencode`, `codex` or `agy` on your `PATH`. The installer tells you which it found. Without one, only `delegate` fails; everything else works. `deepseek` and `agy` also need `BRAIN_DELEGATE_TRUST=1`, see Cost and privacy.

## Layout

```
.claude-plugin/marketplace.json   marketplace entry
plugin/                           the plugin Claude Code installs
  .mcp.json  hooks/  skills/  commands/  agents/
  mcp/server.py                   stdlib MCP server, no dependencies
  engine/                         recall, sync, viewer, delegate, graph (Python stdlib)
  scripts/brain.py                shim the hooks call
examples/make-demo-vault.py       sample data
docs/tools/                       scripts that made the screenshots and video
install.sh
```

## Known limits

- Not tested on native Windows. Use WSL.
- `where` needs a git repo as the working directory.
- Semantic search (`recall sem`) is optional and needs extra packages; keyword search works without them.
- Note quality depends on the summary model. Check a few notes before you trust the open-items board.

## License

MIT. See [LICENSE](LICENSE).
