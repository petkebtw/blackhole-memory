<div align="center">

# 🕳️ blackhole-memory

<a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square"></a>
<img alt="Python 3.9+" src="https://img.shields.io/badge/python-3.9%2B-3776AB?style=flat-square&logo=python&logoColor=white">
<img alt="Claude Code plugin" src="https://img.shields.io/badge/Claude%20Code-plugin-D97757?style=flat-square">
<img alt="No dependencies" src="https://img.shields.io/badge/dependencies-none-brightgreen?style=flat-square">

**Claude Code forgets everything when a session ends. This gives it a memory.** 🧠

[**🚀 Install**](#-install) &nbsp;·&nbsp; [✨ Features](#-what-you-get) &nbsp;·&nbsp; [🖼️ Screenshots](#%EF%B8%8F-screenshots) &nbsp;·&nbsp; [🔒 Privacy](#-privacy-and-cost) &nbsp;·&nbsp; [⚙️ Settings](#%EF%B8%8F-settings)

<img src="docs/media/map-overview.jpg" alt="The map: sessions as stars around a black hole" width="860">

<sub>Map screenshots are from a real vault. Terminal and viewer shots use a made-up sample vault.</sub>

</div>

## 🤔 Why use it?

| Without it 😩 | With it 😎 |
|---|---|
| "Where did we leave off?" You explain everything again. | The session starts with your recent work, decisions and open tasks already there. |
| You fixed this exact error last month and forgot how. | You get a heads-up about past errors before you edit the file. |
| Half-finished tasks disappear between sessions. | Open tasks are tracked and ticked off when later work finishes them. |
| No idea what happened across your projects. | A map and a viewer show every session, searchable. |

## ✨ What you get

- 🧠 **Memory.** After each session, a short note is saved: what happened, what was decided, what is still open.
- 💬 **Smart recall.** When you start a session or ask something related, the matching notes show up on their own.
- ✅ **Open items.** Unfinished tasks are tracked and closed automatically when you finish them.
- 🔎 **Fast code lookup.** Ask where something lives and get `file:line`, so Claude reads a few lines instead of a whole file.
- 🤝 **Delegation.** Hand boring jobs (big searches, long logs, boilerplate) to another AI tool and get back just the answer.
- 🗺️ **A map and a viewer.** See all your sessions as a map, or browse and search them in your browser.
- 🔒 **Private.** Everything is plain markdown files on your computer. No account, no cloud.

## 🚀 Install

You need the [Claude Code CLI](https://docs.claude.com/en/docs/claude-code), Python 3.9 or newer, and macOS, Linux or WSL.

For the optional map plugin you also need [Obsidian](https://obsidian.md) 1.7.2 or newer (desktop) and Node 18 or newer.

```bash
curl -fsSL https://raw.githubusercontent.com/petkebtw/blackhole-memory/main/install.sh | bash
```

Restart Claude Code, then type `/blackhole open`. That's it. 🎉

<details>
<summary>🔧 Install options</summary>

Add these after `bash -s --` when piping:

| Flag | What it does |
|---|---|
| *(none)* | Installs the plugin plus two helpers: `context-mode` and `context7` |
| `--minimal` | Installs only the plugin |
| `--all` | Everything above, plus `caveman` (shorter replies) |
| `--demo` | Adds a sample vault so you can try it with no history |
| *(Obsidian)* | With Node 18+ the installer also puts the map and the Blackhole brain panel into the memory vault. Open that vault, turn off Restricted mode, enable both plugins. |
| `--obsidian PATH` | Also installs the two Obsidian plugins into another vault (repeatable) |
| `--no-obsidian` | Skips the Obsidian plugins |
| `--local` | Installs Ollama and pulls a local model (about 18 GB) for the Ask chat and `delegate local` |
| `--model NAME` | Model for `--local` (default `qwen3:30b-a3b-instruct-2507-q4_K_M`; set `BH_LOCAL_MODEL` to match) |
| `--no-plugin` | Skips the Claude Code steps. Handy to add Obsidian or the local model later |
| `--uninstall` | Removes the plugin. Your notes are kept. |

Prefer to do it by hand?

```bash
claude plugin marketplace add petkebtw/blackhole-memory
claude plugin install blackhole-memory@blackhole
```

The helpers are optional. `context-mode` keeps big tool output out of the chat and `context7` fetches current library docs.

</details>

## 💬 Local model and chat

Run `bh-viewer`, open `http://127.0.0.1:37778` and use the **Chat** tab. In Obsidian the **Ask** tab of the brain panel does the same. A local Ollama model searches your notes, opens the one you ask for (the map flies to it and a Back button brings the chat back), lists and closes open items, writes notes into `Local agent notes/`, writes code, and can hand a job to another AI. `bh-local` is the terminal version. Forwarding a job to another AI is off by default; set `BH_LOCAL_DELEGATE=1` to let the chat do it.

`bh-local` is the same model in your terminal, laid out like Claude Code: a boxed welcome, `●` tool lines with `⎿` results and diffs, a spinner, a slash-command menu (`/help`, `/clear`, `/model`, `/image`, `/status`), Ctrl+V image paste, and a Yes/No menu before every shell command (it defaults to No).

Install it with `--local`, or add it later: `curl -fsSL https://raw.githubusercontent.com/petkebtw/blackhole-memory/main/install.sh | bash -s -- --no-plugin --local`.
`delegate` accepts `local` as an agent too. Edits from it need `BH_ALLOW_WRITE=1`.

## 🗺️ Obsidian plugin and map

The 3D black-hole map also ships as an Obsidian plugin and a standalone one-file build. Source is in [`obsidian-map/`](obsidian-map/). It is based on [williamwasen's second-brain-black-hole](https://github.com/williamwasen/second-brain-black-hole) (MIT, license kept in that folder).

```bash
cd obsidian-map && npm install
npm run build:plugin   # main.js + styles.css for Obsidian
npm run install:local -- /path/to/vault   # build and copy into a vault, no store review needed
npm run import -- <notes-folder>   # one-file HTML map
```

## 💬 Commands

Type these in Claude Code:

| Command | What it does |
|---|---|
| `/blackhole open` | 📋 Show your open tasks |
| `/blackhole search <words>` | 🔍 Find a past session |
| `/blackhole where <name>` | 📍 Find where code lives |
| `/blackhole why <thing>` | 🕰️ See the history of a file or topic |
| `/blackhole map` | 🗺️ Open the viewer in your browser |
| `/blackhole sync` | 🔄 Save new sessions now |
| `/blackhole stats` | 📊 See what the plugin added and saved |

## 🖼️ Screenshots

<p align="center"><img src="docs/media/terminal.png" alt="The tools running in the terminal" width="800"></p>

**🗺️ The map.** Your vault is plain markdown with links, so any notes or map tool can read it. These shots use the map from [this MIT project](https://github.com/williamwasen/second-brain-black-hole). Its source and Obsidian plugin are included in [`obsidian-map/`](obsidian-map/), with extra features added on top.

<p align="center"><img src="docs/media/map-zoom.jpg" alt="Zoomed in: note titles around the black hole" width="800"></p>

| Home dashboard | Stats panel |
|---|---|
| ![](docs/media/map-home.jpg) | ![](docs/media/map-you.jpg) |

**🌐 The viewer.** `/blackhole map` opens a small page at `http://127.0.0.1:37778` with search, an open-items board and a graph. It only listens on your own computer.

<p align="center"><img src="docs/media/viewer-tour.gif" alt="Viewer tour: search a note, open items, graph" width="800"></p>

| Notes | Open items | Graph |
|---|---|---|
| ![](docs/media/viewer-notes.png) | ![](docs/media/viewer-board.png) | ![](docs/media/viewer-graph.png) |

## 📊 Does it save tokens?

Maybe, maybe not. We don't claim it yet. 🤷

Run `/blackhole stats` to see your own numbers: what the plugin added to your chats, what it saved by blocking whole-file reads, and what the session summaries cost. These are estimates, so treat any saving as unproven until your own stats show it.

## 🔒 Privacy and cost

- 🏠 **Everything stays on your computer.** Notes, index and logs are local files. The plugin makes no network calls of its own.
- 🤖 **Summaries use your Claude usage.** When a session ends (or after about 55 minutes idle), it runs `claude -p --model haiku` with tools off to write the note. It backs off when your five-hour or seven-day usage is high.
- 📝 **Notes come from your transcripts,** so treat the vault as sensitive.
- 🙈 **Secrets are hidden in the logs.** Tokens, passwords, `Bearer` values and `user:pass@` credentials are replaced with `[redacted]`.
- 🚫 **Delegation is off until you opt in** for `deepseek` and `agy`. They can't be forced read-only (a test showed `opencode` wrote a file even in a read-only sandbox). Set `BH_DELEGATE_TRUST=1` to accept that. `codex` runs in its own read-only sandbox and needs no opt-in.
- ✏️ **Edits through delegation** also need `BH_ALLOW_WRITE=1`, and the folder must be inside your current project.

## ⚙️ Settings

You don't need to change anything. If you want to, set these environment variables:

<details>
<summary>📋 All settings</summary>

| Variable | Default |
|---|---|
| `BH_VAULT` | `~/.local/share/blackhole-memory/vault` |
| `BH_STATE` | `~/.local/state/bh-sync` |
| `BH_SYNC_DIR` | the bundled `plugin/engine` |
| `BH_DELEGATE_TRUST` | unset (deepseek and agy refused) |
| `BH_ALLOW_WRITE` | unset (delegate edits refused) |
| `BH_IDLE_SECONDS` | `3300` |

Project aliases live in an optional `~/.config/blackhole-memory/rules.json` (or the file named by `BH_RULES`). The format is described at the top of `plugin/engine/bh_sync.py`. Without it, sessions are filed under the folder they started in.

Delegation needs at least one of `opencode`, `codex` or `agy` on your `PATH`. The installer tells you which it found. Without one, only delegation fails. Everything else works.

</details>

<details>
<summary>🧰 For tinkerers: MCP tools, skills, hooks</summary>

**MCP tools** (server name `blackhole`)

| Tool | Use |
|---|---|
| `recall_search`, `recall_get` | Find past sessions, then read one |
| `where` | `file:line` for a symbol or path (run inside a git repo) |
| `touched`, `why`, `related` | Which sessions touched a file; history and neighbours of a topic |
| `open_items`, `item_done`, `item_drop`, `item_reopen` | The open-item tracker |
| `sync` | Save new sessions now |
| `delegate` | Hand a job to `deepseek` (opencode), `agy` or `codex` |

**Also included**

- Skills: `recall`, `delegate`, `open-items`
- Agents: `finder` (read-only locator, haiku) and `delegator` (sonnet)
- Hooks: session-start map, prompt recall, a guard against whole-file reads of big files, grep and delegate nudges, a pre-flight that surfaces past errors for the file you are about to edit, a tool log, and pre-compact and session-end summaries

</details>

## 🚧 Known limits

- 🪟 Not tested on native Windows. Use WSL.
- 📍 `where` needs a git repo as the working folder.
- 🔎 Semantic search is optional and needs extra packages. Keyword search works without them.
- 📝 Note quality depends on the summary model. Check a few notes before you trust the open-items board.

## 📄 License

MIT. See [LICENSE](LICENSE).
