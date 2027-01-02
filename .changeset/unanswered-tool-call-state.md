---
"@jini-ai/chat": patch
---

Stop treating an unanswered tool call as done. After the run ends it no longer hides an earlier failure from the "Finished with 1 tool error" line, and a result whose outcome nobody confirmed reaches custom tool renderers as `unknown` instead of `complete`.
