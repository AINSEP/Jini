---
"@jini-ai/agent-runtime": patch
"@jini-ai/chat": patch
---

Report a truncated response with the exact terminal reason `output_limit`, show a notice in chat, and stop before executing any tools from the cut-off response. Consumers with an exhaustive list of reasons must handle `output_limit` as a finished turn with potentially partial content.
