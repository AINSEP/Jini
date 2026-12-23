---
"@jini-ai/agent-runtime": patch
"@jini-ai/daemon": patch
---

When the host passes `personalToolApproval`, OpenCode runs now ask before the person's own MCP
tools spend, post, send or delete. The runtime adds `ask` rules to `OPENCODE_CONFIG_CONTENT` without
replacing existing configuration, and the daemon answers OpenCode's ACP permission requests from the
port. No answer, a failing port or missing call arguments refuse the call. A run that falls back to
`opencode run` can not ask: tools that need approval are refused, and the run reports
`personal_tool_approval_refused`. Without the port nothing changes. Cursor and Antigravity are not supported.
