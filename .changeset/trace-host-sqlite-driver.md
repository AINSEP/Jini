---
"@jini-ai/provider-plugins": patch
---

`openDefaultLocalTrace` and `openAppTrace` take the host's own SQLite library as `open` and
`openReader`, for example `node:sqlite`. With both given, `better-sqlite3` is never loaded. Giving
only one is refused.
