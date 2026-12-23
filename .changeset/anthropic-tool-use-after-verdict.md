---
'@jini-ai/agent-runtime': patch
---

Anthropic tool calls are now published only once the reply is known to be usable. A reply cut off at the output limit, or ended by an error, no longer leaves a `tool_use` event that never gets a result.
