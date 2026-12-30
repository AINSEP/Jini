---
"@jini-ai/admin": patch
"@jini-ai/chat": patch
---

The shared tab stream now sends the headers a frontend session bridge asks for, so page tools reconnect after a reload. Pass the bridge's `openStream` arguments to `openTabEventSource` unchanged.
