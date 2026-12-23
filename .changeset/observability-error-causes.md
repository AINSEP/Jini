---
'@jini-ai/core': patch
'@jini-ai/observability': patch
'@jini-ai/provider-plugins': patch
---

A thrown error's `cause` chain and `AggregateError` members now go with it, masked: in the stack that
is saved and sent, in an exported span's `errorMessage`, and as a `causes` context in Sentry. New in
`@jini-ai/core/redaction`: `errorChain`, `thrownCauses`, `thrownMessages`, `thrownStack`.
