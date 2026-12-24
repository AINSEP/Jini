---
'@jini-ai/daemon': patch
'@jini-ai/mcp': patch
---

A version conflict that names record ids is reported as a conflict again, not a plain bad request, and the ids still reach the caller.
