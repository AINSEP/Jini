---
"@jini-ai/core": patch
"@jini-ai/agent-runtime": patch
"@jini-ai/daemon": patch
---

Route native OpenCode shell and patch deletes in ACP sessions and standalone runs through the existing delete approval card. Other tool calls continue under OpenCode's configured permissions. Require the delete approval hook to be ready before a managed chat turn starts.
