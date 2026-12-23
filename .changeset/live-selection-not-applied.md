---
'@jini-ai/protocol': patch
'@jini-ai/daemon': patch
---

Always-on chats no longer report a model or reasoning effort the launched process never received.
`live_chat_status` now carries `notApplied`: one entry per requested setting the launch could not
apply, with the code `LIVE_CHAT_MODEL_NOT_APPLIED` or `LIVE_CHAT_EFFORT_NOT_APPLIED` and a reason.
ACP runtimes select over their protocol and are unchanged.
