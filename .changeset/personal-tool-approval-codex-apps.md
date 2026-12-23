---
"@jini-ai/agent-runtime": patch
---

Codex live chat now puts the person's apps (connectors) and installed plugin MCP servers in front of
the host's approval port too, not only the servers in `mcp_servers`. A configured per-app, per-account
or per-tool reviewer is set back to the person. If a plugin's servers can not be listed, the session
is not reported as approval-supported. A plugin that pre-approves one of its own tools in its own
manifest is not asked about, because Codex does not report that setting.
