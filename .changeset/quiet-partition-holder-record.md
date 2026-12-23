---
'@jini-ai/desktop-host': patch
---

The partition holder record is no longer rewritten and flushed to disk every few seconds while the app is open. It is written when it changes, and retried a few times after a failed write. `heartbeatMs` is still accepted and now does nothing.
