---
"@jini-ai/agent-runtime": patch
---

Say when a model returned nothing. An Ollama reply, or one read straight from a provider adapter, that stops normally without text, tool calls or reasoning now ends as an error that can be retried, as the shared provider turn already did. A reply with reasoning only is no longer reported as empty; adapters send a `reasoning` status when the first of it arrives.
