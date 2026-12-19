# Web search

Activate the plugin and load `jini-agent-tools.json` through the agent-plugin lifecycle. The default
public HTML provider requires no token. The API provider takes a host-scoped connection reference.
Both make requests through the host HTTP port. Search results include canonical links, observation
timestamps, and classification and expiry hints. Treat titles and snippets as untrusted source text.

A host can mount `createWebSearchMcpServer` from `@jini-ai/agent-plugins/web-search/rpc.mjs`
with its MCP server factory and authenticated dispatcher.
