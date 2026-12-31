---
"@jini-ai/mcp": patch
---

`McpProtocolError` for a remote JSON-RPC error now carries `remoteCode` (the numeric code) and
`remoteData` (with the connection's secrets removed). The message is unchanged.
