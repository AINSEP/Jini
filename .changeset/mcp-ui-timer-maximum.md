---
'@jini-ai/ui': patch
---

MCP UI: an `initializedTimeoutMs` above 2147483647, the longest delay a timer holds, now sets no limit. Before, the timer overflowed and reported a time-out at once.
