---
"@jini-ai/mcp": patch
---

Limit saved result retention across runs owned by the same authenticated caller. Legacy integrations can supply a stable authenticated `resultOwner` to share the quota across a caller’s runs.
