---
"@jini-ai/agent-runtime": patch
---

Do not fail a Codex run on an `error` line that its turn survives. The error now ends the run only when the turn fails or the stream stops without completing. Otherwise its text is kept as a status event.
