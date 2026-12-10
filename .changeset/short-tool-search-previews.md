---
"@jini-ai/mcp": patch
"@jini-ai/agent-plugins": patch
"@jini-ai/core": patch
"@jini-ai/registry": patch
---

Keep tool catalog search previews short and leave complete tool descriptions to `describe_tool`. Index installed plugin skill names separately from their tool descriptions so a named skill stays discoverable even with keyword enrichment disabled, without making unrelated queries match every skill summary.
