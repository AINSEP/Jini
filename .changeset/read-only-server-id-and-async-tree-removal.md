---
"@jini-ai/mcp": patch
"@jini-ai/platform": patch
---

- The confirmation card for a new external MCP connection shows the ID read-only; a changed ID was always refused.
- `removeDirectoryTree` no longer blocks the event loop while it restores write permission on a large tree.
