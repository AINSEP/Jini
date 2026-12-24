---
"@jini-ai/office": patch
---

When `mountStickies` cannot start React, it now shows the failure's own text in the root instead of
leaving it blank, and passes the failure to the new optional `onError` callback.
