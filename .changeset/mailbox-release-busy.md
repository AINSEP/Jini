---
"@jini-ai/daemon": patch
---

Closing a chat or shutting down no longer fails when another process holds the shared mailbox database. The address is released on the next heartbeat.
