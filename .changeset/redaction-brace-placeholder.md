---
'@jini-ai/core': patch
'@jini-ai/observability': patch
---

A template placeholder such as `password={pwd}` is no longer masked. Only a bare name in braces,
unquoted and with no digits, is left as written.
