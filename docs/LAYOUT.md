# Layout

This repo (`~/blackhole-brain`, origin `petkebtw/blackhole-memory`) is the only place with code.

## Code
- `plugin/` Claude Code plugin `blackhole-memory`: `engine/` (bh_sync.py, viewer.py, local_agent.py, ...), `hooks/`, `mcp/server.py` (MCP tools incl. `shot`), `skills/`, `commands/`, `agents/`.
- `obsidian-map/` the 3D map Obsidian plugin (id `second-brain-black-hole`, upstream: williamwasen/second-brain-black-hole, MIT). Sources in `obsidian/` and `src/`. Build: `npm ci && npm run build:plugin` (writes `main.js`, `styles.css`, which are git-ignored).
- `obsidian-panel/` the sidebar plugin. Prebuilt `main.js`/`styles.css`, edited by hand, no build step.
- `scripts/deploy-local.sh` pushes this checkout to the live machine.
- `install.sh` is the public curl installer. It uses the same layout.

## Vault
- Default vault for a fresh install: `~/.local/share/blackhole-memory/vault` (override with `BH_VAULT`; `SB_VAULT` still works in the MCP server and hooks).
- On the author's machine that path is a symlink to `~/secondbraind/vault`. `~/secondbraind` holds only the vault and some mp4 files. The notes never live in this repo.
- State (events, logs, agent activity): `~/.local/state/bh-sync` (`BH_STATE`).

## Deploy (this machine)
`scripts/deploy-local.sh [--dry-run] [--no-build]`
1. rsyncs `plugin/` into the installed plugin dir, read from `~/.claude/plugins/installed_plugins.json` (`blackhole-memory@blackhole`).
2. Builds `obsidian-map` and copies `main.js`, `manifest.json`, `styles.css` into `<vault>/.obsidian/plugins/second-brain-black-hole/`.
3. Copies the panel's `main.js` and `styles.css` into the vault's panel plugin dir (manifest untouched).
Then restart Claude sessions and reload the Obsidian plugins.

## Marketplace and installer
- `.claude-plugin/marketplace.json` makes this repo a Claude marketplace named `blackhole`; its plugin source is `./plugin`.
- `~/.claude/plugins/marketplaces/blackhole` is a clone of the same remote. Keep it equal to this repo with `git -C ~/.claude/plugins/marketplaces/blackhole fetch ~/blackhole-brain main && git -C ~/.claude/plugins/marketplaces/blackhole reset --hard FETCH_HEAD`.
- `install.sh` adds the marketplace (local checkout if run from one, else GitHub), installs the plugin, and copies the two Obsidian plugins into the vault.

## Publish
Commits are local only. The owner reviews and runs `git -C ~/blackhole-brain push origin main`. After a push, `claude plugin marketplace update blackhole && claude plugin update blackhole-memory@blackhole` refreshes installed copies.
