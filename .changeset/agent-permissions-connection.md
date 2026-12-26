---
"@jini-ai/agent-runtime": minor
"@jini-ai/chat": minor
"@jini-ai/daemon": minor
"@jini-ai/mcp": minor
---

Supply the whole Agent permissions (Full CLI access) connection. `@jini-ai/agent-runtime/agent-permissions` holds the switches, their all-on default and the run options they mean, and `useAgentPermissions` in `@jini-ai/chat/react` connects a host's `load`/`save` store to the chat settings dialog.

`createAgentPermissionApprovals` in `@jini-ai/mcp/federation/approvals` turns on both approval cards over a host's confirmation-card port: personal tools that spend, post, send or delete, and native deletes.

A run can now carry its own approval cards (`approvals` on `AgentExecutor.run`), or say it is `'unattended'`: it then takes no live session for a card and does not get the person's own tools. The eight switch names are exported as `AGENT_PERMISSION_LABELS`.
