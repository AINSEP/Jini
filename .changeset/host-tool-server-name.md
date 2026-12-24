---
"@jini-ai/core": minor
"@jini-ai/daemon": minor
"@jini-ai/mcp": minor
---

A host can name its MCP tool server in a CLI settings file that other apps share (Antigravity). The new
`mcpServerName` executor option sets the name the run's permission grant is written for, and
`createInheritedMcpPreparation` takes the matching `serverName` option for the registration. Both default
to `jini`, so nothing changes for a host that sets neither. `assertMcpServerName` is the shared check.
