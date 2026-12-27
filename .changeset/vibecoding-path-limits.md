---
"@jini-ai/vibecoding": patch
---

File-tree projects no longer cap relative paths at 200 characters or 32 segments by default. Hosts
can set `limits.maxPathLength` and `limits.maxDepth`. Filesystem name and path limits still apply.
