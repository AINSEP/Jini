---
"@jini-ai/chat": patch
---

Cancelling a page action that never finishes now frees the page queue, so later page actions such as navigation run instead of timing out.
