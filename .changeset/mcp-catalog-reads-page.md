---
"@jini-ai/mcp": patch
---

Catalog discovery answers are paged instead of cut to one huge text block: an oversized `search_tools` or `describe_tool` result goes through the saved-result pages (`read_tool_result`) in the standard command surface as well as the run tool host, so a very large input schema reaches the model whole, page by page. A catalog read too large for the page store is returned in full rather than refused with the generic saved-result error. Ordinary tool call results keep their existing limits.
