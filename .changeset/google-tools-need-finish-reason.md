---
"@jini-ai/agent-runtime": patch
---

A Gemini reply that requests tools but ends without a finish reason, or with a reason other than
STOP, no longer runs or publishes those tool calls. The turn reports an error instead.
