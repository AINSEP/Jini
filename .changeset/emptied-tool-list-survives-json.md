---
"@jini-ai/mcp": patch
"@jini-ai/agent-plugins": patch
---

A tool list with every tool switched off stays off on a host that stores it as a JSON column. It is now saved as `[""]`; rows saved as `[ ]` still read as none.
