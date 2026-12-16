---
"@jini-ai/agent-runtime": patch
"@jini-ai/daemon": patch
---

Codex MCP calls in the run log: result images move from the result text to the `tool_result` event's `media` field, result text over 64 KiB is cut with a marker naming kept and total bytes, and arguments over 64 KiB keep their shape with long strings cut. A delegated result marker in a Codex result is now passed on, so the daemon's result correlation replaces the verified echo with a note, as it already did for Claude. The model still receives every byte: these are the run log's copies.
