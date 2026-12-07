---
"@jini-ai/daemon": patch
"@jini-ai/mcp": patch
---

Restore run management and agent discovery for existing assistant hosts. The host defaults
`mcp.launch.runManagement` and `mcp.launch.agentList` to on. Set either to `false` if the app
does not serve those routes. Standalone MCP still only advertises those helpers when enabled by
`JINI_RUN_MANAGEMENT=1` or `JINI_AGENT_LIST=1`. Component discovery still requires a host catalog.

Batch startup discovery now skips informational descriptors that have no input schema.
Trusted browser switches prepare the replacement view before retiring the active one. The host
supplies a target-bound bridge that does not retarget the existing view during preparation.
