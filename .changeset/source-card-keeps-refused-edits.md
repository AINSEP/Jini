---
"@jini-ai/ui": minor
"@jini-ai/mcp": patch
---

Editing a source keeps the editor open and shows the reason when the save is refused, and the fields
follow the draft (choosing an HTTP transport for an MCP server now shows its URL). The source list's
update call resolves whether the save was stored and why not; the item card accepts
fieldSpecsForDraft, and a port reports a refused write with updateError on the item it resolves.
