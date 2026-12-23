---
"@jini-ai/agent-runtime": patch
---

Tool calls from OpenCode 2.x are recognized. Its `run --format json` frames name a call `id` and have
no `callID`, so every tool call was dropped from the run. 1.x frames are read as before. The 2.x
shapes were taken from upstream's source (v2.6.7); no real 2.x run was made.
