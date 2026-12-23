---
"@jini-ai/agent-runtime": minor
---

`createCliProbeCache` returns a `fresh({})` method: it resolves with the result of a forced scan whose
probe starts after the call, or rejects with that scan's error, in both `background` and `await` modes.
Callers waiting for the same scan share it.
