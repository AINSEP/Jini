---
'@jini-ai/core': patch
'@jini-ai/diagnostics': patch
---

A `BEGIN PRIVATE KEY` line with no `END` line no longer masks everything after it. Only key-like
content following the header is masked, so prose and code samples that mention the header keep their
text. A block with an `END` line is masked as before.
