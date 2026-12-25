---
"@jini-ai/agent-runtime": patch
---

A metadata probe that times out or is aborted now stops the helper processes it started, not only the CLI itself (POSIX).
