---
"@jini-ai/core": patch
---

`isSameOriginBrowserWrite` takes an optional `expectedScheme`, so a host that knows the scheme the browser used can refuse the other one. Without it the check behaves as before.
