---
"@jini-ai/agent-runtime": patch
---

Provider tool schemas: a type that contains itself through `allOf` no longer overflows the stack, and `allOf` members keep the fields behind `$ref` aliases, `$ref` siblings and shared properties.
