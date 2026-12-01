---
"@jini-ai/user-management": minor
"@jini-ai/core": patch
"@jini-ai/cms": patch
---

Retire the unused alternate Roles, Policies and Users admin screens, their controllers and composition exports, contributor factories and username-in-Trash error. Remove the boot-token diagnostic and test-only grant preloading option.

Reuse core identity and reviewed-mail contracts, and share grant checks and owner counting. The live React screens, API handlers, storage adapters and authorization rules remain in place. See development/cut-log/w2-165.md for the retired APIs and restoration references.
