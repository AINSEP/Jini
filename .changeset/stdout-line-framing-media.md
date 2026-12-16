---
"@jini-ai/daemon": patch
"@jini-ai/agent-runtime": patch
---

Structured agent stdout reaches the run log as whole, projected lines instead of one `stdout` event per 64 KiB pipe read. Images are summarized and long strings bounded (16 KiB, with a "truncated, kept N of M characters" note) in every `stdout` and `raw` diagnostic copy, whether or not the host negotiated delegated-result correlation. A line over 32 MiB becomes one notice that names its size. Codex `item.updated` frames for MCP and shell calls are parsed instead of kept as raw lines.
