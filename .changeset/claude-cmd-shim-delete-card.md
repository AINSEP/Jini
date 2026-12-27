---
"@jini-ai/core": patch
"@jini-ai/agent-runtime": patch
"@jini-ai/daemon": patch
---

On Windows, a Claude Code install launched through a `.cmd` shim now gets a live session, so the delete approval card is shown instead of the run being refused. The shim quoting also keeps backslashes that come before a `"` or `%`.
