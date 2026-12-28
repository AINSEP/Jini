---
'@jini-ai/platform': patch
---

Add `@jini-ai/platform/fs/guarded-reader/windows`. Windows has no no-follow open flag, so descriptor reads were always refused there. Pass `createWindowsGuardedReaderFilesystem` as the reader's filesystem to enable them.
