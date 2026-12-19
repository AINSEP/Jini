# Security guidance

Activate the plugin through the agent-plugin lifecycle. The `security_inspect` tool checks text
locally and reports rule IDs and remediation. It accepts an optional fenced JSON settings block
with `disabledRules` and up to twelve case-sensitive `literalRules`, each with a `custom-` ID
and its literal `text`. Invalid settings leave the built-in rules active.

For a separate MCP transport, pass the host's MCP server factory and dispatcher to
`createSecurityGuidanceMcpServer` from `@jini-ai/agent-plugins/security-guidance/rpc.mjs`.
