---
name: brain-recall
description: Use before asking the user about past work, before Read/Grep on code, or when a task may repeat earlier work. Searches past-session memory and locates code cheaply through the brain MCP tools.
---

# brain-recall

1. Past work: `recall_search` (keywords) then `recall_get` for ONE id. Read the note path only if the digest is not enough.
2. Code: call `where` BEFORE Read/Grep. Then Read with offset/limit around the hit. Never Read a whole file over 300 lines.
3. History of a thing: `why`, `related`, `touched`.
4. Treat results as stale hints. Verify a named file or function still exists before recommending it.
5. Never print big output (minified bundles, `my-brain.html`): pipe through `cut -c1-200`.
