---
"@jini-ai/integrations": patch
---

The credential write-files tool now tells the caller why a write could not be prepared (no provider for the address, missing branch, provider error). Before, those failures were plain errors, which reach the caller as a redacted internal error.
