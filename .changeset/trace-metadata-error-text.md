---
"@jini-ai/provider-plugins": minor
---

SQLite traces with `capture` set to `metadata` or `off` no longer hold error messages. A reported error keeps its type, code, ids and code locations, including those of its causes. To keep redacted messages as before, set the new `errorText` setting to `redacted`. `full` capture is unchanged.
