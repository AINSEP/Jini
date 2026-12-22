---
"@jini-ai/agent-runtime": patch
---

The provider connection test and model discovery now use the same transport as the other provider requests: by default they connect to the address the base-URL check resolved. A supplied `fetchFn` or `requestInit.dispatcher` is used as before, and the connection test now refuses redirects on that path, as model discovery already did.
