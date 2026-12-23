---
'@jini-ai/core': minor
'@jini-ai/daemon': patch
'@jini-ai/observability': minor
'@jini-ai/provider-plugins': minor
---

A model turn now records `firstEventMs`, the time to its first thinking, text or tool event, so a turn
that thinks or calls a tool first no longer looks silent until it writes. AI runs show it as "First
activity" beside "First text" (formerly "First reply"). `ttftMs` is unchanged.
