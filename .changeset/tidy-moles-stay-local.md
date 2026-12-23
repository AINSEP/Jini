---
"@jini-ai/core": patch
---

`exportSafeHost` keeps a loopback address such as `127.0.0.1`, so exported data can name a server on the same
computer. Every other numeric address is still dropped.
