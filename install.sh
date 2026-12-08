#!/usr/bin/env bash
# blackhole-brain installer.  bash install.sh [--minimal] [--all] [--demo] [--uninstall]
#   (default)   plugin + companions: context-mode, context7
#   --minimal   plugin only
#   --all       plugin + companions + caveman (terse reply style)
#   --demo      also write a sample vault so you can try it without history
#   --uninstall remove the plugin (your vault and state are kept)
set -euo pipefail

REPO="petkebtw/blackhole-brain"
MARKET="blackhole"
PLUGIN="blackhole-brain@${MARKET}"
VAULT="${BRAIN_VAULT:-$HOME/.local/share/blackhole-brain/vault}"

say()  { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m  %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx\033[0m  %s\n' "$*" >&2; exit 1; }

MODE=default DEMO=0 UNINSTALL=0
for a in "$@"; do
  case "$a" in
    --minimal) MODE=minimal ;;
    --all) MODE=all ;;
    --demo) DEMO=1 ;;
    --uninstall) UNINSTALL=1 ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) die "unknown option: $a" ;;
  esac
done

command -v claude >/dev/null  || die "Claude Code CLI not found. Install it first: https://docs.claude.com/en/docs/claude-code"
command -v python3 >/dev/null || die "python3 not found (3.9 or newer needed)"
python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || die "python3 is older than 3.9"

if [ "$UNINSTALL" = 1 ]; then
  claude plugin uninstall "$PLUGIN" || true
  claude plugin marketplace remove "$MARKET" || true
  say "removed. Your vault ($VAULT) and ~/.local/state/brain-sync were left alone."
  exit 0
fi

# Install from a local checkout when run inside one, otherwise from GitHub.
SRC="$REPO"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || true)"
[ -n "$HERE" ] && [ -f "$HERE/.claude-plugin/marketplace.json" ] && SRC="$HERE"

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
if [ -n "$found" ]; then say "delegate backends found:$found (deepseek/agy stay off until you set BRAIN_DELEGATE_TRUST=1, see README)"
else warn "no delegate backend found (opencode, codex or agy). Everything else works; the delegate tool will report an error until you install one."; fi

mkdir -p "$VAULT"
if [ "$DEMO" = 1 ]; then
  ROOT="$HERE"; [ -f "$ROOT/examples/make-demo-vault.py" ] || { ROOT="$(mktemp -d)"; git clone --depth 1 "https://github.com/$REPO" "$ROOT" >/dev/null 2>&1; }
  python3 "$ROOT/examples/make-demo-vault.py" "$VAULT"
fi

say "done. Restart Claude Code, then try:  /brain open"
echo "   vault: $VAULT   (override with BRAIN_VAULT)"
echo "   Session summaries use 'claude -p --model haiku' in the background. See README, section Cost."
