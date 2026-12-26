---
"@jini-ai/daemon": patch
"@jini-ai/chat": patch
---

When the live session for native delete approval does not start, the run now goes one-shot instead of
being refused, and reports `native_delete_approval_unsupported`: deletes by the agent's shell commands
and file tools are not held in that run. The chat shows that status as a notice.
