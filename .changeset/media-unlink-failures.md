---
"@jini-ai/cms": patch
---

One failing file removal no longer ends the unlink pass. `runBlobGcUnlinkPass` and `runBlobGcCycle`
now resolve with a `failed` list (hash, storage key, error text) instead of rejecting; failed journal
entries stay for the next run. A host that caught the rejection reads `failed` instead.
