#!/usr/bin/env python3
"""bh <recall|delegate|viewer|bh_sync|preflight|route|sync|map> ...  Runs the bundled engine (or $BH_SYNC_DIR)."""
import os, subprocess, sys
D = os.environ.get("BH_SYNC_DIR") or os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "engine")
ALIAS = {"sync": ("recall", ["sync"]), "map": ("viewer", [])}
if len(sys.argv) < 2:
    sys.exit("usage: bh recall|delegate|sync|map|bh_sync|preflight|route ...")
cmd, rest = sys.argv[1], sys.argv[2:]
if cmd in ALIAS:
    cmd, pre = ALIAS[cmd]; rest = pre + rest
if cmd not in {"recall", "delegate", "viewer", "bh_sync", "preflight", "route"}:
    sys.exit(f"unknown command {cmd}")
sys.exit(subprocess.call([sys.executable, os.path.join(D, cmd + ".py"), *rest]))
