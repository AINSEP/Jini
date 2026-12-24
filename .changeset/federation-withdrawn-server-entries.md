---
"@jini-ai/mcp": patch
---

A federated server that is removed or disabled after it failed to connect no longer keeps an entry in
the admission or failure accounting. A changed server that cannot reconnect now shows only why it
failed, not its earlier admission.
