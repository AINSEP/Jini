---
"@jini-ai/vibecoding": patch
---

File-tree project limits can be raised without bound: metadata reads allocate as they go instead of
preallocating from `limits.maxFiles`, and each limit accepts `Number.POSITIVE_INFINITY`.
