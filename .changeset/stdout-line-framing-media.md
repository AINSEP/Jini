---
"@jini-ai/daemon": patch
"@jini-ai/agent-runtime": patch
---

Structured agent stdout reaches the run log as whole, projected lines instead of one `stdout` event per 64 KiB pipe read. Images are summarized and long strings bounded (16 KiB, with a "truncated, kept N of M characters" note) in every `stdout` and `raw` diagnostic copy, whether or not the host negotiated delegated-result correlation. A line over the parser's 8 MiB line limit (`MAX_STREAM_LINE_CHARS`, now exported from `@jini-ai/agent-runtime/stream-line-limit`) becomes one notice that names its size. A UTF-8 character split across two pipe reads is decoded whole, and no cut splits a surrogate pair. Codex `item.updated` frames for MCP and shell calls are parsed instead of kept as raw lines.
