#!/usr/bin/env bash
# Deploy this checkout to the live machine. Idempotent.
#   scripts/deploy-local.sh [--dry-run] [--no-build]
# 1. rsync plugin/ into the installed Claude Code plugin dir (path read from installed_plugins.json)
# 2. build obsidian-map, copy main.js + manifest.json + styles.css into <vault>/.obsidian/plugins/second-brain-black-hole/
# 3. copy obsidian-panel main.js + styles.css into the vault's existing panel plugin dir
# Vault = $BH_VAULT, else ~/secondbraind/vault if it exists, else ~/.local/share/blackhole-memory/vault.
set -euo pipefail

DRY=0 BUILD=1
for a in "$@"; do
  case "$a" in
    -n|--dry-run) DRY=1 ;;
    --no-build) BUILD=0 ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "unknown option: $a" >&2; exit 2 ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REG="$HOME/.claude/plugins/installed_plugins.json"
KEY="blackhole-memory@blackhole"

LIVE="$(python3 - "$REG" "$KEY" <<'PY'
import json, sys
try:
    entries = json.load(open(sys.argv[1]))["plugins"].get(sys.argv[2]) or []
    print(entries[0]["installPath"] if entries else "")
except (OSError, ValueError, KeyError):
    print("")
PY
)"
[ -n "$LIVE" ] && [ -d "$LIVE" ] || { echo "plugin $KEY not installed (see $REG). Run install.sh first." >&2; exit 1; }

if [ -n "${BH_VAULT:-}" ]; then VAULT="$BH_VAULT"
elif [ -d "$HOME/secondbraind/vault" ]; then VAULT="$HOME/secondbraind/vault"
else VAULT="$HOME/.local/share/blackhole-memory/vault"; fi
[ -d "$VAULT/.obsidian" ] || { echo "no Obsidian vault at $VAULT" >&2; exit 1; }

run() { if [ "$DRY" = 1 ]; then echo "[dry-run] $*"; else "$@"; fi; }

# 1. Claude plugin. No --delete for .in_use and caches: only our own tree is mirrored.
RS=(rsync -a --delete --exclude '__pycache__' --exclude '.in_use' "$ROOT/plugin/" "$LIVE/")
if [ "$DRY" = 1 ]; then CH="$("${RS[@]}" -n -i | grep -c '^[<>c*]' || true)"; else CH="$("${RS[@]}" -i | grep -c '^[<>c*]' || true)"; fi

# 2. Map plugin
if [ "$BUILD" = 1 ] && [ "$DRY" = 0 ]; then
  ( cd "$ROOT/obsidian-map"
    [ -d node_modules ] || npm ci --no-audit --no-fund >/dev/null
    npm run build:plugin >/dev/null )
fi
MAPDST="$VAULT/.obsidian/plugins/second-brain-black-hole"
[ "$DRY" = 1 ] || [ -f "$ROOT/obsidian-map/main.js" ] || { echo "obsidian-map/main.js missing; run without --no-build" >&2; exit 1; }
MAPN=0
for f in main.js manifest.json styles.css; do
  if ! cmp -s "$ROOT/obsidian-map/$f" "$MAPDST/$f" 2>/dev/null; then MAPN=$((MAPN+1)); run install -D -m 644 "$ROOT/obsidian-map/$f" "$MAPDST/$f"; fi
done

# 3. Panel: keep the manifest (and plugin id) the vault already has.
PANDST=""
for d in blackhole-brain-panel brain-panel; do [ -d "$VAULT/.obsidian/plugins/$d" ] && { PANDST="$VAULT/.obsidian/plugins/$d"; break; }; done
PANN=0
if [ -n "$PANDST" ]; then
  for f in main.js styles.css; do
    if ! cmp -s "$ROOT/obsidian-panel/$f" "$PANDST/$f"; then PANN=$((PANN+1)); run install -m 644 "$ROOT/obsidian-panel/$f" "$PANDST/$f"; fi
  done
fi

echo "mode:   $([ "$DRY" = 1 ] && echo dry-run || echo applied)"
echo "plugin: $CH changed paths -> $LIVE"
echo "map:    $MAPN of 3 files updated -> $MAPDST"
echo "panel:  $PANN of 2 files updated -> ${PANDST:-none found}"
echo "restart Claude sessions (plugin) and reload Obsidian plugins (map, panel) to pick this up."
