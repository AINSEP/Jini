---
"@jini-ai/observability": patch
---

The secret-only redaction now masks a value named in camel case (`dbPassword`, `clientSecret`, `refreshToken`),
not only the label on its own or joined with `_` or `-`. Paging and tokenizer names such as `nextPageToken`,
switch values, and code references stay readable.
