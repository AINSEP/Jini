---
"@jini-ai/core": patch
"@jini-ai/observability": patch
"@jini-ai/chat": patch
---

Secret masking now hides a whole quoted value when brackets stand between the label and the quote,
including every string of a list. Strict observability masking also hides signed-URL signature
parameters and long hexadecimal `key=` values; text a person typed in chat keeps those.

`@jini-ai/core/redaction` additionally exports `VALUE_OPENERS` and `SIGNED_QUERY_RE`.
