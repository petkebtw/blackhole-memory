#!/usr/bin/env python3
"""brain <recall|delegate|viewer|brain_sync|preflight|sync|map> ...  Runs the bundled engine (or $BRAIN_SYNC_DIR)."""
import os, subprocess, sys
D = os.environ.get("BRAIN_SYNC_DIR") or os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "engine")
ALIAS = {"sync": ("recall", ["sync"]), "map": ("viewer", [])}
if len(sys.argv) < 2:
    sys.exit("usage: brain recall|delegate|sync|map|brain_sync|preflight ...")
cmd, rest = sys.argv[1], sys.argv[2:]
if cmd in ALIAS:
    cmd, pre = ALIAS[cmd]; rest = pre + rest
if cmd not in {"recall", "delegate", "viewer", "brain_sync", "preflight"}:
    sys.exit(f"unknown command {cmd}")
sys.exit(subprocess.call([sys.executable, os.path.join(D, cmd + ".py"), *rest]))
