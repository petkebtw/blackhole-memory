#!/usr/bin/env python3
"""Write a bigger fictional vault (6 projects, ~240 sessions) so the map looks dense, like a few months of real use.

usage: python3 make-large-vault.py [DIR]
"""
import datetime as dt, pathlib, random, sys, uuid

DIR = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "large-vault")
rnd = random.Random(7)
PROJECTS = {
 "Tidepool": (["Added", "Fixed", "Refactored", "Profiled", "Documented"], ["tide table parser", "harbor API client", "swell chart renderer", "alert scheduler", "offline cache", "map tile loader", "unit converter", "CSV exporter"]),
 "Lanternfish": (["Built", "Debugged", "Tuned", "Wrote tests for", "Moved"], ["sprite atlas packer", "audio mixer", "save file format", "input remapper", "particle system", "level loader", "shader hot reload", "pathfinding grid"]),
 "Fernwood": (["Set up", "Migrated", "Hardened", "Automated", "Monitored"], ["nightly backups", "reverse proxy", "DNS resolver", "VPN tunnel", "disk health checks", "container updates", "firewall rules", "log rotation"]),
 "Quartzline": (["Designed", "Implemented", "Benchmarked", "Simplified", "Reviewed"], ["job queue", "rate limiter", "auth middleware", "webhook retries", "schema migration", "search index", "feature flags", "audit log"]),
 "Moth": (["Drafted", "Cleaned up", "Prototyped", "Reworked", "Shipped"], ["onboarding flow", "settings page", "dark theme", "keyboard shortcuts", "empty states", "icon set", "export dialog", "release notes"]),
 "Driftwood": (["Scripted", "Investigated", "Replaced", "Cut", "Compared"], ["build times", "dependency tree", "flaky tests", "memory leak", "startup path", "CI cache", "lint rules", "docker image size"]),
}
TOPICS = ["Caching", "Testing", "Performance", "Networking", "Tooling", "Refactoring", "Debugging", "Security", "Docs", "Automation"]
start = dt.datetime(2026, 9, 20, 9, 0)
n = 0
for proj, (verbs, nouns) in PROJECTS.items():
    (DIR / proj).mkdir(parents=True, exist_ok=True)
    (DIR / proj / f"{proj}.md").write_text(f'---\ntitle: "{proj}"\ntype: project\n---\nDemo project.\n')
    for i in range(40):
        verb, noun = rnd.choice(verbs), rnd.choice(nouns)
        title = f"{verb} {noun}" + (f" ({i})" if i >= 8 else "")
        when = start + dt.timedelta(days=rnd.randint(0, 78), hours=rnd.randint(0, 9), minutes=rnd.randint(0, 59))
        topics = rnd.sample(TOPICS, 2)
        sid = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"{proj}-{i}"))
        f = DIR / proj / f"Record - {title}.md"
        opens = [f"Follow up on {rnd.choice(nouns)}"] if rnd.random() < 0.35 else []
        f.write_text(f'''---
title: "Record: {title}"
type: "session"
session: "{sid}"
project: "{proj}"
cwd: "~/{proj.lower()}"
started: "{when.isoformat()}.000Z"
ended: "{(when + dt.timedelta(minutes=rnd.randint(15, 90))).isoformat()}.000Z"
prompts: {rnd.randint(3, 20)}
tool_calls: {rnd.randint(10, 80)}
topics: ["{topics[0]}", "{topics[1]}"]
summarized: "{(when + dt.timedelta(hours=1)).isoformat()}"
trigger: "session end"
---
Claude Code session `{sid[:8]}` in `~/{proj.lower()}`. Project: [[{proj}/{proj}|{proj}]]. Topics: [[Topics/{topics[0]}|{topics[0]}]], [[Topics/{topics[1]}|{topics[1]}]].

## Summary
{verb} the {noun} after it started getting in the way of other work.

## What we did
- {verb} the {noun} in `src/{noun.split()[0]}.ts`
- Checked the result against the {rnd.choice(nouns)}
- Wrote the decision down so it is not re-litigated

## Decisions
- Kept the {noun} small and tested instead of generalizing it
{('## Open' + chr(10) + chr(10).join('- ' + o for o in opens) + chr(10)) if opens else ''}''')
        n += 1
(DIR / "Topics").mkdir(exist_ok=True)
for t in TOPICS:
    (DIR / "Topics" / f"{t}.md").write_text(f'---\ntitle: "{t}"\ntype: topic\n---\nSessions about {t}.\n')
print(f"wrote {n} sessions to {DIR}")
