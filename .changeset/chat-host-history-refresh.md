---
"@jini-ai/chat": patch
---

A host `refreshSignal.subscribe` now refreshes the whole saved history for every agent, including during a local turn. An older snapshot never overwrites or drops the person's unsent, in-progress or just-sent turns.
