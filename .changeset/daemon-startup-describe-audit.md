---
'@jini-ai/daemon': patch
---

The tool-call history no longer gets one `describe_tool` entry per tool when a run starts. Those reads
come from the server publishing its startup tools, not from the model. `ToolCatalogQuery` has a new
optional `describeForStartup`; descriptions the model asks for are still recorded.
