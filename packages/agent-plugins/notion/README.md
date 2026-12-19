# Notion

Activate the plugin, and configure a host connection with the integration token. Share the
parent page with the integration and pass the connection reference to each tool. The host
credential port supplies the token at invocation. The host HTTP port needs access to
`https://api.notion.com`.

Load `jini-agent-tools.json` through the agent-plugin lifecycle. The contribution declares
`create_page` as destructive because that effect requires confirmation even under a host's
direct-approval policy. To serve the same tools on a separate MCP transport, pass the host's
`createMcpToolServer` and its authenticated, approval-aware dispatcher to `createNotionMcpServer`
from `@jini-ai/agent-plugins/notion/rpc.mjs`.
