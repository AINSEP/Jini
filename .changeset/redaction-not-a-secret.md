---
"@jini-ai/core": patch
"@jini-ai/observability": patch
---

Redaction now leaves `true`, `false`, `null`, `undefined`, a comparison, and the call a declared variable is set from as they are beside a name such as `password` or `token`, and no longer masks the first word of a sentence that follows a tool name ending that way.
