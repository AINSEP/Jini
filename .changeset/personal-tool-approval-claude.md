---
"@jini-ai/core": patch
"@jini-ai/agent-runtime": patch
"@jini-ai/daemon": patch
---

Claude live chats can ask before the person's own MCP tools spend, post, send or delete: pass
`personalToolApproval` to `createAgentExecutor`, and `approvedSchedule` on a scheduled run so calls
approved with the schedule are not asked again. No answer refuses the call. One-shot runs and other
runtimes can not ask and report a `personal_tool_approval_unsupported` status. Without the option
nothing changes.
