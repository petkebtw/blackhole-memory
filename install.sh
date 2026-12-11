#!/usr/bin/env bash
# blackhole-memory installer.  bash install.sh [--minimal] [--all] [--demo] [--uninstall]
#   (default)   plugin + companions: context-mode, context7
#   --minimal   plugin only
#   --all       plugin + companions + caveman (terse reply style)
#   --demo      also write a sample vault so you can try it without history
#   --obsidian PATH  also install the Obsidian plugins into that vault (needs node 18+). The memory vault always gets them,
#                    and becomes the vault Obsidian opens at launch. Plugin files are overwritten on every run.
#   --no-obsidian    skip the Obsidian plugins
#   --local          install Ollama and pull a local model (about 18 GB), for the Ask chat and `delegate local`
#   --model NAME     model for --local (default qwen3:30b-a3b-instruct-2507-q4_K_M)
#   --no-plugin      skip the Claude Code plugin steps (only the Obsidian plugins, launchers and --local)
#   --uninstall remove the plugin (your vault and state are kept)
set -euo pipefail

REPO="petkebtw/blackhole-memory"
MARKET="blackhole"
PLUGIN="blackhole-memory@${MARKET}"
VAULT="${BH_VAULT:-$HOME/.local/share/blackhole-memory/vault}"
MODEL_DEFAULT="qwen3:30b-a3b-instruct-2507-q4_K_M"

say()  { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m  %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx\033[0m  %s\n' "$*" >&2; exit 1; }

MODE=default DEMO=0 UNINSTALL=0 OBS=() NO_OBS=0 LOCAL=0 NO_PLUGIN=0 MODEL="$MODEL_DEFAULT"
while [ $# -gt 0 ]; do
  a="$1"; shift
  case "$a" in
    --obsidian) [ $# -gt 0 ] || die "--obsidian needs a vault path"; OBS+=("$1"); shift ;;
    --no-obsidian) NO_OBS=1 ;;
    --local) LOCAL=1 ;;
    --model) [ $# -gt 0 ] || die "--model needs a model name"; MODEL="$1"; shift ;;
    --no-plugin) NO_PLUGIN=1 ;;
    --minimal) MODE=minimal ;;
    --all) MODE=all ;;
    --demo) DEMO=1 ;;
    --uninstall) UNINSTALL=1 ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) die "unknown option: $a" ;;
  esac
done

[ "$NO_PLUGIN" = 1 ] || command -v claude >/dev/null  || die "Claude Code CLI not found. Install it first: https://docs.claude.com/en/docs/claude-code"
command -v python3 >/dev/null || die "python3 not found (3.9 or newer needed)"
python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || die "python3 is older than 3.9"

if [ "$UNINSTALL" = 1 ]; then
  claude plugin uninstall "$PLUGIN" || true
  claude plugin marketplace remove "$MARKET" || true
  rm -f "$HOME/.local/bin/bh-viewer" "$HOME/.local/bin/bh-local"
  say "removed. Your vault ($VAULT) and ~/.local/state/bh-sync were left alone."
  exit 0
fi

# Install from a local checkout when run inside one, otherwise from GitHub.
SRC="$REPO"
# Only trust a checkout when this file is a real script on disk (not piped from curl, where the folder would be the cwd).
HERE=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || true)"
  [ -f "$HERE/.claude-plugin/marketplace.json" ] || HERE=""
fi
[ -n "$HERE" ] && SRC="$HERE"

if [ "$NO_PLUGIN" = 0 ]; then
say "adding marketplace from $SRC"
claude plugin marketplace add "$SRC" || warn "marketplace add failed or already present, continuing"
say "installing $PLUGIN"
claude plugin install "$PLUGIN"
# "install" does nothing when it is already there, so pull the newest marketplace and plugin explicitly.
claude plugin marketplace update "$MARKET" >/dev/null 2>&1 || true
claude plugin update "$PLUGIN" 2>&1 | tail -1 || true
fi

add_companion() {   # add_companion <plugin@marketplace> <marketplace-repo>
  local plugin="$1" repo="$2" name="${1#*@}"
  claude plugin marketplace add "$repo" >/dev/null 2>&1 || true
  if claude plugin install "$plugin" >/dev/null 2>&1; then say "installed $plugin"; else warn "could not install $plugin (skipping)"; fi
}
if [ "$NO_PLUGIN" = 0 ] && [ "$MODE" != minimal ]; then
  add_companion context-mode@context-mode mksglu/context-mode
  add_companion context7@context7-marketplace upstash/context7
fi
if [ "$NO_PLUGIN" = 0 ] && [ "$MODE" = all ]; then
  add_companion caveman@caveman JuliusBrussee/caveman
fi

# Tools the delegate command can hand work to. Optional, any one is enough.
found=""
for t in opencode codex agy; do command -v "$t" >/dev/null && found="$found $t"; done
if [ -n "$found" ]; then say "delegate backends found:$found (deepseek/agy stay off until you set BH_DELEGATE_TRUST=1, see README)"
else warn "no delegate backend found (opencode, codex or agy). Everything else works; the delegate tool will report an error until you install one."; fi

mkdir -p "$VAULT"
if [ "$DEMO" = 1 ]; then
  ROOT="$HERE"; [ -f "$ROOT/examples/make-demo-vault.py" ] || { ROOT="$(mktemp -d)"; git clone --depth 1 "https://github.com/$REPO" "$ROOT" >/dev/null 2>&1; }
  python3 "$ROOT/examples/make-demo-vault.py" "$VAULT"
fi

# Where the plugin's files ended up: the marketplace clone holds the Obsidian sources, the cache holds the running engine.
MKT="$HOME/.claude/plugins/marketplaces/$MARKET"
ENGINE=""
for d in "$HOME/.claude/plugins/cache/$MARKET/blackhole-memory"/*/engine "$MKT/plugin/engine" "$HERE/plugin/engine"; do
  [ -f "$d/viewer.py" ] && ENGINE="$d"
done

# Source tree for the Obsidian plugins: a local checkout, the marketplace clone, or a fresh clone.
src_root() {
  # A local checkout wins. Otherwise always take a fresh clone: the marketplace clone can be stale (its pull fails silently),
  # which is how an old Obsidian look kept getting installed. The marketplace clone is only a last resort when offline.
  [ -n "$HERE" ] && [ -f "$HERE/obsidian-map/package.json" ] && [ -f "$HERE/obsidian-panel/main.js" ] && { echo "$HERE"; return; }
  local t; t="$(mktemp -d)"
  if git clone --depth 1 "https://github.com/$REPO" "$t" >/dev/null 2>&1; then echo "$t"; return; fi
  [ -f "$MKT/obsidian-map/package.json" ] && [ -f "$MKT/obsidian-panel/main.js" ] && { warn "could not reach GitHub, using the older local copy" >&2; echo "$MKT"; return; }
  return 1
}

install_obsidian() {   # install_obsidian <vault> <source root>
  local v="$1" root="$2" dir
  mkdir -p "$v/.obsidian/plugins/second-brain-black-hole" "$v/.obsidian/plugins/blackhole-brain-panel"
  cp "$root/obsidian-map/main.js" "$root/obsidian-map/styles.css" "$root/obsidian-map/manifest.json" "$v/.obsidian/plugins/second-brain-black-hole/"
  cp "$root/obsidian-panel/main.js" "$root/obsidian-panel/styles.css" "$root/obsidian-panel/manifest.json" "$v/.obsidian/plugins/blackhole-brain-panel/"
  python3 - "$v/.obsidian/community-plugins.json" <<'PY'
import json, os, sys
p = sys.argv[1]
cur = json.load(open(p)) if os.path.exists(p) else []
for i in ("second-brain-black-hole", "blackhole-brain-panel"):
    if i not in cur:
        cur.append(i)
json.dump(cur, open(p, "w"), indent=2)
PY
  # Same look as the author's vault: write look.json over the visual settings. Other keys (lastVisit, ownerName, ...) are kept.
  python3 - "$v/.obsidian/plugins/second-brain-black-hole/data.json" "$root/obsidian-map/look.json" <<'PY'
import json, os, sys
p, look = sys.argv[1], sys.argv[2]
try:
    cur = json.load(open(p)) if os.path.exists(p) else {}
except ValueError:
    cur = {}
cur.update(json.load(open(look)))
json.dump(cur, open(p, "w"), indent=2)
PY
  say "Obsidian plugins installed (overwritten with this version) in $v"
}

set_default_vault() {   # set_default_vault <vault>: register it with Obsidian and make it the one that opens at launch
  local v; v="$(cd "$1" && pwd)"
  if pgrep -x obsidian >/dev/null 2>&1 || pgrep -x Obsidian >/dev/null 2>&1; then
    warn "Obsidian is running and rewrites its settings on exit. Close it fully and re-run, or the default vault will not stick."
  fi
  python3 - "$v" <<'PY'
import hashlib, json, os, sys
vault = sys.argv[1]
home = os.path.expanduser("~")
cands = [
    os.path.join(home, ".config/obsidian/obsidian.json"),
    os.path.join(home, ".var/app/md.obsidian.Obsidian/config/obsidian/obsidian.json"),
    os.path.join(home, "snap/obsidian/current/.config/obsidian/obsidian.json"),
    os.path.join(home, "Library/Application Support/obsidian/obsidian.json"),
]
found = [c for c in cands if os.path.exists(c)]
if not found:  # Obsidian never started yet: create the native one
    found = [cands[3] if sys.platform == "darwin" else cands[0]]
    os.makedirs(os.path.dirname(found[0]), exist_ok=True)
for path in found:
    try:
        cfg = json.load(open(path))
    except (OSError, ValueError):
        cfg = {}
    vaults = cfg.setdefault("vaults", {})
    vid = next((k for k, x in vaults.items() if x.get("path") == vault), None)
    if vid is None:
        vid = hashlib.sha1(vault.encode()).hexdigest()[:16]
        vaults[vid] = {"path": vault, "ts": 0}
    import time
    for k, x in vaults.items():
        x.pop("open", None)
    vaults[vid]["open"] = True
    vaults[vid]["ts"] = int(time.time() * 1000)
    json.dump(cfg, open(path, "w"), separators=(",", ":"))
    print("default vault set in " + path)
PY
}

if [ "$NO_OBS" = 0 ]; then
  if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
    warn "node/npm not found, skipping the Obsidian plugins (need node 18+). Re-run with --no-plugin once node is installed."
  elif ROOT="$(src_root)"; then
    if [ ! -f "$ROOT/obsidian-map/main.js" ]; then
      say "building the Obsidian map plugin (one-time npm install, about a minute)"
      ( cd "$ROOT/obsidian-map" && npm ci --ignore-scripts --no-audit --no-fund >/dev/null && npm run build:plugin >/dev/null ) || { warn "map plugin build failed, skipping Obsidian"; ROOT=""; }
    fi
    if [ -n "$ROOT" ]; then
      for v in "$VAULT" "${OBS[@]:-}"; do [ -n "$v" ] && install_obsidian "$v" "$ROOT"; done
      set_default_vault "$VAULT" || warn "could not set the default Obsidian vault"
    fi
  else
    warn "could not get the Obsidian plugin sources, skipping them"
  fi
fi

# Launchers, so the viewer and the local chat are one command.
if [ -n "$ENGINE" ]; then
  mkdir -p "$HOME/.local/bin"
  cat > "$HOME/.local/bin/bh-viewer" <<EOF
#!/bin/sh
# Starts the blackhole-memory viewer on http://127.0.0.1:37778
E=\$(ls -d "\$HOME"/.claude/plugins/cache/$MARKET/blackhole-memory/*/engine 2>/dev/null | tail -1)
exec python3 "\${E:-$ENGINE}/viewer.py" "\$@"
EOF
  cat > "$HOME/.local/bin/bh-local" <<EOF
#!/bin/sh
# Terminal chat with the local Ollama model (notes, memory search, code, forwarding to other AIs)
E=\$(ls -d "\$HOME"/.claude/plugins/cache/$MARKET/blackhole-memory/*/engine 2>/dev/null | tail -1)
PY="\$HOME/.local/share/blackhole-memory/venv/bin/python"; [ -x "\$PY" ] || PY=python3
exec "\$PY" "\${E:-$ENGINE}/local_agent.py" chat "\$@"
EOF
  chmod +x "$HOME/.local/bin/bh-viewer" "$HOME/.local/bin/bh-local"
  say "launchers: bh-viewer, bh-local (in ~/.local/bin)"
else
  warn "engine not found yet, skipped the bh-viewer and bh-local launchers (re-run after installing the plugin)"
fi

if [ "$LOCAL" = 1 ]; then
  # Terminal chat UI (paste, images, history). Own venv so the system Python stays untouched.
  VENV="$HOME/.local/share/blackhole-memory/venv"
  if [ ! -x "$VENV/bin/python" ]; then python3 -m venv "$VENV" >/dev/null 2>&1 || warn "could not create a venv for the chat UI (bh-local falls back to a plain prompt)"; fi
  [ -x "$VENV/bin/pip" ] && "$VENV/bin/pip" install -q prompt_toolkit >/dev/null 2>&1 || warn "could not install prompt_toolkit, bh-local falls back to a plain prompt"
  command -v wl-paste >/dev/null || command -v xclip >/dev/null || warn "no wl-paste or xclip found: Ctrl+V cannot paste clipboard images in bh-local (install wl-clipboard or xclip)"
  if ! command -v ollama >/dev/null && [ ! -x "$HOME/.local/bin/ollama" ]; then
    case "$(uname -s)-$(uname -m)" in
      Linux-x86_64) ASSET=ollama-linux-amd64.tar.zst ;;
      Linux-aarch64|Linux-arm64) ASSET=ollama-linux-arm64.tar.zst ;;
      *) ASSET="" ;;
    esac
    if [ -z "$ASSET" ]; then warn "install Ollama yourself from https://ollama.com/download, then run: ollama pull $MODEL"
    elif ! command -v zstd >/dev/null; then warn "zstd is needed to unpack Ollama. Install it and re-run with --local --no-plugin"
    else
      say "installing Ollama into ~/.local"
      curl -fsSL "https://github.com/ollama/ollama/releases/latest/download/$ASSET" | zstd -dc | tar -x -C "$HOME/.local" || warn "Ollama download failed"
    fi
  fi
  OLL="$(command -v ollama || echo "$HOME/.local/bin/ollama")"
  if [ -x "$OLL" ]; then
    curl -fs http://127.0.0.1:11434/api/version >/dev/null 2>&1 || { nohup "$OLL" serve >/dev/null 2>&1 & sleep 4; }
    say "pulling $MODEL (large download)"
    "$OLL" pull "$MODEL" || warn "model pull failed, run: ollama pull $MODEL"
    [ "$MODEL" = "$MODEL_DEFAULT" ] || echo "   set BH_LOCAL_MODEL=$MODEL so the chat uses it"
    say "pulling the vision model (qwen2.5vl:7b, about 6 GB) so you can paste images"
    "$OLL" pull qwen2.5vl:7b || warn "vision pull failed, images will not work. Run: ollama pull qwen2.5vl:7b"
  fi
fi

say "done."
[ "$NO_PLUGIN" = 1 ] || echo "   Restart Claude Code, then try:  /blackhole open"
echo "   vault: $VAULT   (override with BH_VAULT)"
echo "   viewer: bh-viewer   then http://127.0.0.1:37778   (chat: the Ask tab, or bh-local in a terminal)"
[ "$NO_OBS" = 1 ] || echo "   Obsidian: fully quit and reopen it so the new plugin code loads. Then open the vault above, turn off Restricted mode in Settings > Community plugins, then enable the two Blackhole plugins"
echo "   Session summaries use 'claude -p --model haiku' in the background. See README, section Cost."
