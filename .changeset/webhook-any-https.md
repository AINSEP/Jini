---
"@jini-ai/integrations": minor
---

`sendTextNotification` takes `allowAnyHttps` to post `{ text }` to any other public https webhook. It then needs a `fetch` that refuses private addresses; build one with `guardedFetch` from `@jini-ai/platform/http/guarded` (see the webhooks README). Failures are `TextNotificationError` with a `code`.
