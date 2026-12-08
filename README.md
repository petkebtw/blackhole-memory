<div align="center">

# blackhole-memory

<a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square"></a>
<img alt="Python 3.9+" src="https://img.shields.io/badge/python-3.9%2B-3776AB?style=flat-square&logo=python&logoColor=white">
<img alt="Claude Code plugin" src="https://img.shields.io/badge/Claude%20Code-plugin-D97757?style=flat-square">
<img alt="No dependencies" src="https://img.shields.io/badge/dependencies-none-brightgreen?style=flat-square">

**Claude Code forgets everything when a session ends. This gives it a memory.**
It writes a note after every session, brings back the relevant ones when you start the next, and keeps a list of what you left unfinished.

[**Install**](#quick-start) &nbsp;·&nbsp; [What you get](#what-you-get) &nbsp;·&nbsp; [Map](#the-map) &nbsp;·&nbsp; [Viewer](#the-local-viewer) &nbsp;·&nbsp; [Privacy](#cost-and-privacy) &nbsp;·&nbsp; [Config](#configuration)

<img src="docs/media/map-overview.jpg" alt="The map: sessions as stars around a black hole" width="860">

<sub>The map screenshots are from a real vault. The terminal and viewer shots use a made-up sample vault (`examples/`).</sub>

</div>

## Why

| Without it | With it |
|---|---|
| "Where did we leave off on the auth rewrite?" You re-explain it from scratch. | The session opens with the project's recent work, decisions and open items already in view. |
| You fixed this exact error last month and don't remember how. | A pre-flight hook surfaces past errors for that file before you edit it. |
| Half-finished tasks vanish between sessions. | Open items are tracked, closed when later work resolves them, and shown on a board. |
| You can't see what happened across projects. | A map and a local viewer show every session, searchable. |

Everything is a plain markdown vault on your machine. No account, no cloud, no dependencies beyond Python.

## Quick start

Needs the [Claude Code CLI](https://docs.claude.com/en/docs/claude-code), `python3` 3.9+, and macOS, Linux or WSL.

```bash
curl -fsSL https://raw.githubusercontent.com/petkebtw/blackhole-memory/main/install.sh | bash
```

Restart Claude Code, then run `/blackhole open`.

> [!TIP]
> No history yet? Add `--demo` to the installer. It writes a sample vault so every tool has something to show.

<details>
<summary>Installer options and manual install</summary>

Options (pass after `bash -s --` when piping):

| flag | what it does |
|---|---|
| *(none)* | the plugin, plus two companion plugins: `context-mode` and `context7` |
| `--minimal` | the plugin only |
| `--all` | everything above, plus `caveman` (a terse reply style) |
| `--demo` | also writes a sample vault so you can try it with no history |
| `--uninstall` | removes the plugin; your vault and state are kept |

By hand:

```bash
claude plugin marketplace add petkebtw/blackhole-memory
claude plugin install blackhole-memory@blackhole
```

The companions are optional. `context-mode` keeps large tool output out of the conversation and `context7` fetches current library docs.

</details>

## What you get

### Memory

When a session ends, a short note is written to a local vault (plain markdown): what happened, what was decided, what is still open. At session start and on each prompt, a hook injects only the digests that match. The session-start map is about 250 tokens.

### Code lookup

`where` returns `file:line symbol` for a name or path, so the agent can read 40 lines instead of a whole file. A guard hook denies whole-file reads of files over 300 lines and points to `where`.

### Delegation

`delegate` sends bounded jobs (repo-wide search, summarizing a long log, boilerplate, first-pass review) to another agent CLI and returns only the final answer.

### Open items

Unresolved "Open:" lines from past sessions are tracked, closed automatically when later work resolves them, and shown on a board.

<p align="center"><img src="docs/media/terminal.png" alt="Real output of the tools against the sample vault" width="800"></p>

## The map

The vault is plain markdown with wikilinks, so any map or notes tool can read it. These shots use the map from [this MIT project](https://github.com/williamwasen/second-brain-black-hole), which is separate and not bundled.

<p align="center"><img src="docs/media/map-zoom.jpg" alt="Zoomed in: note titles around the black hole" width="800"></p>

| Home dashboard | Stats side panel |
|---|---|
| ![](docs/media/map-home.jpg) | ![](docs/media/map-you.jpg) |

<p align="center"><img src="docs/media/map-pages.jpg" alt="Opening a note from the Pages panel" width="800"></p>

## The local viewer

`/blackhole map` starts a small viewer at `http://127.0.0.1:37778`: notes with search, an open-items board, and a graph of projects and topics. It binds to localhost only.

<p align="center"><img src="docs/media/viewer-tour.gif" alt="Viewer tour: search a note, open items, graph" width="800"></p>

<sub>[Full-quality video (mp4)](docs/media/viewer-tour.mp4)</sub>

| Notes | Open items | Graph |
|---|---|---|
| ![](docs/media/viewer-notes.png) | ![](docs/media/viewer-board.png) | ![](docs/media/viewer-graph.png) |

## MCP tools (server name `blackhole`)

| tool | use |
|---|---|
| `recall_search`, `recall_get` | find past sessions, then read one digest |
| `where` | `file:line` for a symbol or path, run inside a git repo |
| `touched`, `why`, `related` | which sessions touched a file; history and neighbours of an entity |
| `open_items`, `item_done`, `item_drop`, `item_reopen` | the open-item tracker |
| `sync` | ingest new sessions now |
| `delegate` | offload a bounded job to `deepseek` (opencode), `agy` or `codex` |

## Also included

- Skills: `recall`, `delegate`, `open-items`. They tell the agent when to use the tools.
- Command: `/blackhole` with `search`, `open`, `sync`, `stats`, `map`, `where`, `why`.
- Agents: `finder` (read-only locator, haiku) and `delegator` (sonnet).
- Hooks: session start map, prompt recall, big-read guard, grep and delegate nudges, a pre-flight that surfaces past errors for the file you are about to edit, a tool log, pre-compact and session-end summaries.

## Try it without history

```bash
python3 examples/make-demo-vault.py /tmp/demo
BH_VAULT=/tmp/demo BH_STATE=/tmp/demo/.state python3 plugin/scripts/bh.py recall search "cache"
```

Nine fictional sessions across three fictional projects.

## Does it save tokens?

Run `/blackhole stats` to see your own numbers. The hooks log to `recall.log` in the state folder:

- **Added:** the fixed tool and skill descriptions (about 1,200 tokens a session), the injected digests and the nudges.
- **Saved:** each whole-file read the guard blocked, estimated as file size divided by 4, minus 600 tokens for the ranged read that replaces it.
- **Billed separately:** the session summaries, with real token counts and cost from the `claude -p` output.

These are estimates, not API usage, and no one has benchmarked them yet. A quick two-condition test on small tasks showed no clear difference, so treat any saving as unproven until your own stats show it.

## Cost and privacy

- Session summaries call Claude. At session end (and after about 55 minutes idle), the engine runs `claude -p --model haiku` with tools disabled to write the note. That uses your Claude usage. It backs off when your five-hour or seven-day usage gets high (`BH_FIVE_HOUR_AT`, `BH_SEVEN_DAY_AT`).
- Everything stays on your machine. The vault, the index and the logs are local files. The plugin makes no network calls of its own. The notes are generated from your session transcripts, so treat the vault as sensitive.
- The tool log redacts secrets. Bash commands logged to `events.db` have tokens, passwords, `Bearer` values and `user:pass@` credentials replaced with `[redacted]`. The state folder is created owner-only.
- `delegate` is off for `deepseek` and `agy` until you opt in. Neither can be forced read-only: I tested `opencode` and it wrote a file even without `--auto` and inside a read-only bubblewrap mount. Set `BH_DELEGATE_TRUST=1` to accept that. `codex` runs in its own read-only sandbox and needs no opt-in.
- Edits through `delegate` need `BH_ALLOW_WRITE=1` as well, and `cwd` must be inside the current project.
- Stored errors and corrections are redacted the same way as the tool log, and written owner-only.

## Configuration

<details>
<summary>Environment variables and rules file</summary>

All optional, set as environment variables.

| variable | default |
|---|---|
| `BH_VAULT` | `~/.local/share/blackhole-memory/vault` |
| `BH_STATE` | `~/.local/state/bh-sync` |
| `BH_SYNC_DIR` | the bundled `plugin/engine` |
| `BH_DELEGATE_TRUST` | unset (deepseek and agy refused) |
| `BH_ALLOW_WRITE` | unset (delegate edits refused) |
| `BH_IDLE_SECONDS` | `3300` |

Personal project routing (aliases, which project a session started in `~` belongs to) lives in an optional `~/.config/blackhole-memory/rules.json`, or the file named by `BH_RULES`. The format is described at the top of `plugin/engine/bh_sync.py`. Without the file, sessions are filed under the folder they started in.

`delegate` needs at least one of `opencode`, `codex` or `agy` on your `PATH`. The installer tells you which it found. Without one, only `delegate` fails; everything else works. `deepseek` and `agy` also need `BH_DELEGATE_TRUST=1`, see Cost and privacy.

</details>

## Layout

<details>
<summary>Repo layout</summary>

```
.claude-plugin/marketplace.json   marketplace entry
plugin/                           the plugin Claude Code installs
  .mcp.json  hooks/  skills/  commands/  agents/
  mcp/server.py                   stdlib MCP server, no dependencies
  engine/                         recall, sync, viewer, delegate, graph (Python stdlib)
  scripts/bh.py                   shim the hooks call
examples/make-demo-vault.py       sample data
docs/tools/                       scripts that made the screenshots and video
install.sh
```

</details>

## Known limits

- Not tested on native Windows. Use WSL.
- `where` needs a git repo as the working directory.
- Semantic search (`recall sem`) is optional and needs extra packages; keyword search works without them.
- Note quality depends on the summary model. Check a few notes before you trust the open-items board.

## License

MIT. See [LICENSE](LICENSE).
