---
name: brain-open-items
description: Use at session start, when the user asks what is left or pending, or after finishing work that may close an earlier open item.
---

# brain-open-items

1. `open_items` (pass `project` for the current repo).
2. Finished one? `item_done <id>`. Obsolete? `item_drop <id>`. Needs revisiting? `item_reopen <id>`.
3. Surface at most 3 relevant open items to the user, ranked by relevance to the current task. Do not dump the list.
4. Do the ones you can do yourself. Hand over only what needs the user.
