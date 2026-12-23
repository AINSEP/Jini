---
"@jini-ai/core": patch
"@jini-ai/daemon": patch
"@jini-ai/memory": patch
---

Refuse duplicate note creation with HTTP 409. Set `replace: true` to deliberately replace an existing note and receive HTTP 200.
