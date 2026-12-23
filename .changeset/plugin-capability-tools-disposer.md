---
"@jini-ai/plugins": patch
---

`registerEnabled` now resolves to the attachment for the executable plugin tools it subscribes. A host that registers again should call its `dispose({})` first.
