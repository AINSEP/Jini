---
"@jini-ai/core": patch
"@jini-ai/daemon": patch
---

Start-up timing now splits the provider wait into `stream.cli-startup` (spawn to first CLI output) and `stream.model-wait` (first output to first response).
