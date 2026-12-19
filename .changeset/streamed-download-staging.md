---
"@jini-ai/core": patch
"@jini-ai/platform": patch
---

Extend guarded HTTP and private file staging to handle bounded streaming downloads. Publish create-only file copies via a hard link, or fall back to an exclusive copy when links are unavailable. Neither path overwrites a concurrent writer.
