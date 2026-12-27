---
"@jini-ai/core": patch
"@jini-ai/daemon": patch
"@jini-ai/chat": patch
"@jini-ai/ui": patch
---

A run that can not show the native delete approval card is still refused, now with a message that says
why (`DELETE_APPROVAL_UNAVAILABLE`). A new agent behavior switch, `allowDeleteWithoutApproval` (off by
default), lets the user run it one-shot instead; the chat then shows a
`native_delete_approval_unsupported` notice. The assistant can change the switch only through the
user's confirmation card.

A host that builds `AgentBehaviorSettings` itself must add the new key.
