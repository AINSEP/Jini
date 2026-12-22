---
"@jini-ai/daemon": patch
---

A CLI run that reaches its turn cap before producing any text or tool activity is no longer failed with an empty-output error. It ends like other capped runs, with the `max_tool_turns` reason.
