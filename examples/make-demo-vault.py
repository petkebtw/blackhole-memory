#!/usr/bin/env python3
"""Write a small fictional vault (3 projects, 9 sessions) so you can try blackhole-brain without real history.

usage: python3 make-demo-vault.py [DIR]      then:  BRAIN_VAULT=DIR BRAIN_STATE=DIR/.state /path/to/plugin/scripts/brain.py recall search "cache"
"""
import sys, pathlib, uuid, datetime as dt

DIR = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "demo-vault")
D = dt.datetime(2026, 11, 20, 14, 0)
S = [
 ("Weatherly", "Weatherly", ["API Design", "Caching"], "Added a Redis cache in front of the forecast API",
  "Forecast requests hit the upstream provider on every call and the bill was climbing.",
  ["Added `src/cache.ts` with a 10 minute TTL keyed by rounded lat/lon", "Wrapped `getForecast()` in `src/api/forecast.ts` with the cache", "Load test: p95 dropped from 840 ms to 90 ms"],
  ["Chose Redis over an in-process LRU so cache survives deploys", "Rounded coordinates to 2 decimals to raise the hit rate"],
  ["Add cache invalidation when the provider ships a correction", "Check Redis memory limit on the small plan"]),
 ("Weatherly", "Weatherly", ["Auth", "API Design"], "Replaced API keys with signed JWTs for the mobile app",
  "Mobile clients shipped a static key that could not be rotated.",
  ["Added `src/auth/jwt.ts` with 15 minute access tokens", "Added refresh endpoint `POST /v1/refresh`", "Removed the static key from the Android build"],
  ["Chose short-lived JWTs plus refresh tokens instead of sessions, because the app is offline-first"],
  ["Rotate the signing key on a schedule", "Write the migration note for old app versions"]),
 ("Weatherly", "Weatherly", ["Testing"], "Fixed flaky forecast tests by freezing the clock",
  "Three tests failed one run in ten.",
  ["Found `Date.now()` used in `src/units.ts`", "Injected a clock into `formatHour()`", "Ran the suite 50 times, no failures"],
  ["Injected a clock instead of mocking global Date, to keep tests parallel-safe"], []),
 ("Pixelforge", "Pixelforge", ["Rust", "Rendering"], "Moved sprite batching to a single draw call",
  "The tile renderer issued one draw call per sprite and dropped under 40 fps.",
  ["Added `src/batch.rs` with an instance buffer", "Sorted sprites by texture atlas", "Profile: 41 fps to 144 fps on the test map"],
  ["Chose instancing over a geometry shader for portability to older GPUs"],
  ["Handle atlas overflow past 4096 px", "Add a debug overlay for batch count"]),
 ("Pixelforge", "Pixelforge", ["Rust", "Tooling"], "Wrote a hot-reload watcher for shaders",
  "Every shader tweak needed a full rebuild.",
  ["Added `src/watch.rs` using the `notify` crate", "Recompile on save and keep the old pipeline if compile fails"],
  ["Kept the previous pipeline on error so a typo never blanks the screen"], ["Windows path handling not tested"]),
 ("Pixelforge", "Pixelforge", ["Rendering", "Audio"], "Fixed audio crackle on level load",
  "Sound crackled for half a second when a level loaded.",
  ["Traced it to decoding on the audio thread", "Moved decoding to a worker with a ring buffer"],
  ["Decoded ahead of time rather than raising the buffer size, to keep latency low"], []),
 ("Homelab", "Homelab", ["Networking", "Backups"], "Set up nightly encrypted backups to object storage",
  "The NAS had no offsite copy.",
  ["Wrote `backup.sh` using restic with a password file", "Added a systemd timer at 03:10", "Restored a test file to confirm it works"],
  ["Chose restic over rsync for dedup and encryption"], ["Alert on a failed run", "Test a full restore once a quarter"]),
 ("Homelab", "Homelab", ["Networking"], "Moved DNS to a local resolver with ad blocking",
  "Wanted network-wide filtering and faster lookups.",
  ["Installed Unbound on the Pi", "Pointed the router DHCP at it", "Median lookup time 38 ms to 6 ms"],
  ["Ran Unbound alone instead of a filtering suite, to keep the setup small"], ["Add a second resolver for failover"]),
 ("Homelab", "Homelab", ["Monitoring"], "Added uptime checks and a status page",
  "Outages were only noticed when someone complained.",
  ["Deployed a small checker container", "Wrote 6 checks for the main services", "Status page on the LAN"],
  ["Polled every 60 seconds, not 10, to avoid load on the Pi"], ["Send a push notification on failure"]),
]
for i, (proj, pn, topics, title, why, did, dec, op) in enumerate(S):
    when = D + dt.timedelta(days=i * 2, hours=i % 3)
    sid = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"demo-{i}"))
    f = DIR / proj / f"Record - {title}.md"
    f.parent.mkdir(parents=True, exist_ok=True)
    body = f"""---
title: "Record: {title}"
type: "session"
session: "{sid}"
project: "{proj}"
cwd: "~/{proj.lower()}"
started: "{when.isoformat()}.000Z"
ended: "{(when + dt.timedelta(minutes=40)).isoformat()}.000Z"
prompts: {6 + i}
tool_calls: {20 + i * 3}
topics: {topics!r}
summarized: "{(when + dt.timedelta(hours=1)).isoformat()}"
trigger: "session end"
---
Claude Code session `{sid[:8]}` in `~/{proj.lower()}`. Project: [[{proj}/{proj}|{pn}]].

## Summary
{why} {title}.

## What we did
{chr(10).join('- ' + x for x in did)}

## Decisions
{chr(10).join('- ' + x for x in dec)}

{('## Open' + chr(10) + chr(10).join('- ' + x for x in op) + chr(10)) if op else ''}""".replace("['", '["').replace("']", '"]').replace("', '", '", "')
    f.write_text(body)
for proj in {s[0] for s in S}:
    (DIR / proj / f"{proj}.md").write_text(f'---\ntitle: "{proj}"\ntype: project\n---\nDemo project.\n')
print(f"wrote {len(S)} sessions to {DIR}")
