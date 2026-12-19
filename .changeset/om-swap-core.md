---
"@jini-ai/core": patch
---

Allow hosts to select an item fallback when a list handle has no slug characters.

Canonical JSON now sorts keys by UTF-16 code units to match RFC 8785. Select legacy code-point ordering to reproduce existing canonical bytes. The argument digest helper retains its original ordering for persisted consumers.

Add durable owner and workspace settings in SQLite and fail-closed browser settings with atomic backend changes that preserve the stop-all latch.
