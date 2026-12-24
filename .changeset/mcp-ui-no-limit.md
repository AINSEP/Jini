---
"@jini-ai/ui": patch
---

MCP UI: an `initializedTimeoutMs` that is not finite, such as `Infinity`, now sets no limit on loading the view renderer or on the handshake. Before, it ended both at once. The renderer library's own fixed 10 s wait for the sandbox proxy page to report ready still applies; this setting cannot lift it.
