---
"@jini-ai/ui": patch
---

Saving execution settings clears the stored token limit only when the person cleared the field. A form that never held the limit, including after switching provider, leaves it as stored.
