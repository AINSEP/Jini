---
'@jini-ai/memory': patch
---

Two note stores (or two processes) sharing a folder could destroy a renamed note or drop a new note
from the index. If your host has more than one store or process on a folder, pass the new optional
`fileLock` option to each store, for example `{ withFileLock }` from `@jini-ai/platform/fs/file-lock`.
Every note change then holds one lock per folder around its whole read-check-write, waits a bounded
time, and fails without writing if it cannot get the lock.
