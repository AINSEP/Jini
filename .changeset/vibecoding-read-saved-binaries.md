---
"@jini-ai/vibecoding": patch
---

Read saved binary files back from a file-tree project. `readRevision({ revisionId })` returns the revision's UTF-8 files as `parts` and every other file as `{ path, sha256, size }` in `binaries`. `readBytes({ revisionId, relativePath })` returns a file's exact bytes. They throw `SNAPSHOT_EXPIRED` when the revision is no longer retained, and `readBytes` throws `INVALID_PATH` when the revision has no file at that path. `target.snapshot()` is unchanged. A host that implements `FileTreeProject` itself must add both methods.
