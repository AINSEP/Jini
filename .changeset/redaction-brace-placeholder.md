---
'@jini-ai/observability': patch
'@jini-ai/chat': patch
---

A template such as `password={pwd}` that a person types in chat is no longer masked. Only a bare name in braces with no digits, quoted or not, is left as written. `redactSecretShapes` takes `keepPlaceholders` for this and is strict without it, so logs, saved errors and exports mask it.
