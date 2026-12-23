---
"@jini-ai/core": patch
"@jini-ai/observability": patch
"@jini-ai/provider-plugins": patch
---

`recording` on the observability server is now `false` until the store has really opened, so a
read-only disk no longer reports that it is recording. The store is asked to open at start.
`ObservabilityStore` has optional `open` and `opened`, and the SQLite trace store has both.
