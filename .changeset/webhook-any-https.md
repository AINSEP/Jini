---
"@jini-ai/integrations": minor
---

`sendTextNotification` takes `allowAnyHttps` to post `{ text }` to any other public https webhook, through the guarded HTTP client. Failures are `TextNotificationError` with a `code`.
