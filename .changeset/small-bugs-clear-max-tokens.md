---
"@jini-ai/ui": patch
"@jini-ai/core": patch
"@jini-ai/cms": patch
"@jini-ai/admin": patch
---

Clearing the max-tokens limit in model settings now saves `maxTokens: null`, which the execution-credential route accepts and passes to the host writer. Hosts must clear the stored limit on `null` and leave it alone only when the field is omitted.
