#!/usr/bin/env bash
# blackhole-memory installer.  bash install.sh [--minimal] [--all] [--demo] [--uninstall]
#   (default)   plugin + companions: context-mode, context7
#   --minimal   plugin only
#   --all       plugin + companions + caveman (terse reply style)
#   --demo      also write a sample vault so you can try it without history
#   --obsidian PATH  also build and install the Obsidian map plugin into that vault (needs node 18+)
#   --uninstall remove the plugin (your vault and state are kept)
set -euo pipefail

REPO="petkebtw/blackhole-memory"
MARKET="blackhole"
PLUGIN="blackhole-memory@${MARKET}"
VAULT="${BH_VAULT:-$HOME/.local/share/blackhole-memory/vault}"

say()  { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m  %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx\033[0m  %s\n' "$*" >&2; exit 1; }

MODE=default DEMO=0 UNINSTALL=0 OBS=
while [ $# -gt 0 ]; do
  a="$1"; shift
  case "$a" in
    --obsidian) [ $# -gt 0 ] || die "--obsidian needs a vault path"; OBS="$1"; shift ;;
    --minimal) MODE=minimal ;;
    --all) MODE=all ;;
    --demo) DEMO=1 ;;
    --uninstall) UNINSTALL=1 ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) die "unknown option: $a" ;;
  esac
done

command -v claude >/dev/null  || die "Claude Code CLI not found. Install it first: https://docs.claude.com/en/docs/claude-code"
command -v python3 >/dev/null || die "python3 not found (3.9 or newer needed)"
python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || die "python3 is older than 3.9"

if [ "$UNINSTALL" = 1 ]; then
  claude plugin uninstall "$PLUGIN" || true
  claude plugin marketplace remove "$MARKET" || true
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

say "adding marketplace from $SRC"
claude plugin marketplace add "$SRC" || warn "marketplace add failed or already present, continuing"
say "installing $PLUGIN"
claude plugin install "$PLUGIN"

add_companion() {   # add_companion <plugin@marketplace> <marketplace-repo>
  local plugin="$1" repo="$2" name="${1#*@}"
  claude plugin marketplace add "$repo" >/dev/null 2>&1 || true
  if claude plugin install "$plugin" >/dev/null 2>&1; then say "installed $plugin"; else warn "could not install $plugin (skipping)"; fi
}
if [ "$MODE" != minimal ]; then
  add_companion context-mode@context-mode mksglu/context-mode
  add_companion context7@context7-marketplace upstash/context7
fi
if [ "$MODE" = all ]; then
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

if [ -n "$OBS" ]; then
  command -v node >/dev/null && command -v npm >/dev/null || die "node and npm are needed for --obsidian (node 18+)"
  ROOT="$HERE"; [ -f "$ROOT/obsidian-map/package.json" ] || { ROOT="$(mktemp -d)"; git clone --depth 1 "https://github.com/$REPO" "$ROOT" >/dev/null 2>&1 || die "could not download $REPO"; }
  say "building the Obsidian map plugin"
  ( cd "$ROOT/obsidian-map" && npm ci --ignore-scripts --no-audit --no-fund >/dev/null && npm run install:local -- "$OBS" )
fi

say "done. Restart Claude Code, then try:  /blackhole open"
echo "   vault: $VAULT   (override with BH_VAULT)"
echo "   Session summaries use 'claude -p --model haiku' in the background. See README, section Cost."
