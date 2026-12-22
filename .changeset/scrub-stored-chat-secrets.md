---
"@jini-ai/chat": minor
---

Add `scrubStoredChatSecrets` in `@jini-ai/chat/store/runtime`: removes pasted keys from chats stored earlier (titles, message text and message events). It works page by page with a resume cursor, has a counts-only dry run, keeps order and timestamps, and leaves rows of active runs and rows edited meanwhile. A host calls it; nothing runs it automatically.

The pass also covers saved run requests, attempt bases and the SQLite run event log, with `attempts` and `events` counts in the result. A key split across two separately stored chunks is not recognised.
