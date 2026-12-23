---
"@jini-ai/connectors": minor
---

Connections can now read `offline`, `error` (with a reason and code) or `checking`, shown in words on the card and in the "+" menu with Retry. The MCP installer takes `checkConnection`, and a new `list_connectors` tool reports the same status. Code that switches over every `InstalledConnector['status']` value needs the three new cases.
