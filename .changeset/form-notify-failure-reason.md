---
'@jini-ai/cms': patch
---

A failed durable form notification now records why: the mailer's error is logged and carried as `cause`, and a rate-limit or unconfigured-mail code reaches the delivery record. The recipient address and secrets are redacted from the logged error, on the direct path too.
