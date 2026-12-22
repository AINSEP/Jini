---
"@jini-ai/agent-runtime": patch
---

A delete approval can no longer allow the whole workspace for the rest of the turn. A directory grant naming the workspace root is ignored (the approved delete still runs, the next one asks again); grants on subfolders work as before.
