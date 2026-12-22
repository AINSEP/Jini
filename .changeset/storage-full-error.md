---
"@jini-ai/core": minor
"@jini-ai/platform": minor
"@jini-ai/db": patch
---

Add `StorageFullError` (507, `INSUFFICIENT_STORAGE`, free and needed MB) and `assertFreeDiskSpace` in `@jini-ai/platform/fs`. `DatabaseDiskSpaceError` now extends it; its name, code, status and message are unchanged.
