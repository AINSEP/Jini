---
'@jini-ai/server': minor
---

The server no longer depends on `@jini-ai/node-adapters`, which it never imports. Hosts that build
their OS ports with it must list it in their own dependencies.
