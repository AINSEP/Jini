---
"@jini-ai/commerce": patch
---

`listQuarantine` pages: pass the last row returned as `after` with a `limit`. The host attention
reader now pages past other sites' quarantine rows. A host with its own `LedgerTx` adapter must
honour `after`, ordering by `createdAt` then `id`.
