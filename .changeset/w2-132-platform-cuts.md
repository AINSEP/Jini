---
"@jini-ai/platform": minor
---

Retire unused sandbox environment, daemon resource path and process stamp APIs and the
`mail/senders` subpath. Email sender registry and preparation exports remain available
from `@jini-ai/platform/mail`; process metrics use the canonical Core contracts.

Remove unused internal wiring exports and the test-send plan's unread `chosen` field.
Existing prepared plans with that extra field remain accepted. Consolidate duplicate
mail and process helpers without changing their validation or failure policies.

See `development/cut-log/w2-132.md` for the per-symbol removal inventory and retained
Tovu compatibility surfaces. This is a breaking surface reduction for the 0.x line.
