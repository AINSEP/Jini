---
'@jini-ai/memory': patch
---

Two note stores sharing a folder could destroy a renamed note or drop a new note from the index.
Every note change now waits its turn per folder around its whole read-check-write. If several
processes change the same folder, pass the new optional `fileLock` option, for example
`{ withFileLock }` from `@jini-ai/platform/fs/file-lock`. It waits a bounded time and fails without
writing if it cannot get the lock.
