---
'@jini-ai/core': patch
'@jini-ai/observability': patch
'@jini-ai/provider-plugins': patch
---

A failed model turn, tool call or agent run now carries its masked error message into the saved
trace and into what is exported, at every capture level, while error text is saved. New optional
fields: `AiTraceSink.keepsErrorText`, `AiTraceToolCall.errorText` and `ExportedSpan.errorMessage`.
Prompts, replies and successful tool results are not affected.
