# Job applications

Activate the plugin and load `jini-agent-tools.json`. It reads public job boards and parses
application tracker CSV rows or Markdown tables into structured drafts. It performs no
application submissions or tracker writes. The live feed uses the host HTTP port.

For a separate MCP transport, pass the host's MCP factory and dispatcher to
`createApplyToJobsMcpServer` from `@jini-ai/agent-plugins/apply-to-jobs/rpc.mjs`.
