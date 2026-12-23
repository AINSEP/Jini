---
'@jini-ai/memory': patch
---

Two note stores (or two processes) sharing a folder could destroy a renamed note or drop a new note
from the index. Every note mutation now holds one lock file per folder around its whole
read-check-write, waits a bounded time, and fails without writing if it cannot get the lock. A new
optional `fileLock` option supplies another lock implementation; `@jini-ai/memory` now depends on
`@jini-ai/platform`.
