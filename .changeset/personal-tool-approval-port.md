---
"@jini-ai/core": patch
"@jini-ai/mcp": patch
---

Add an optional approval port for calls to the person's own MCP tools (`PersonalToolApprovalPort`,
`askPersonalToolApproval`), a classifier for which calls spend, post, send or delete
(`classifyPersonalToolCall`) and a gate that shows the federation approval card for them
(`createPersonalToolApprovalGate`). Nothing calls the port yet, so behaviour is unchanged.
