---
"@jini-ai/cms": minor
"@jini-ai/core": minor
"@jini-ai/admin": minor
"@jini-ai/user-management": minor
---

Remove unused admin HTTP entry points and dependency aliases, and consolidate credential adapters without changing mounted route behavior.

Use the publish destinations spec factory and inject publish trigger dependencies at handle time. Mail provider request types and refusal codes now live in `@jini-ai/core/contracts/site/cms-mail`; successful Trash moves use `AdminTrashMoveEnvelope` from `@jini-ai/core/contracts/site/cms-trash`. See `development/cut-log/w2-058.md` for retired names and restoration commands.
