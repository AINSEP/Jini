---
"@jini-ai/core": patch
"@jini-ai/observability": patch
"@jini-ai/chat": patch
---

Secret masking now hides a whole quoted value when brackets stand between the label and the quote,
including every string of a list, also in indented code. Strict observability masking also hides
signed-URL signature parameters and long hexadecimal `key=` values; text a person typed in chat keeps
those.

Observability also masks such a value after a colon: header names, JSON keys and cookie headers,
including `set-cookie` as a list or a single string. A validation message listed under a secret label,
such as `{"password":["This field is required."]}`, is now masked too. Nested objects stay readable.

An entry of `pageSecretRedactionRules` may carry a `within` pattern; `redactPageSecretText` honours it,
so pass the rules to it whole.

`@jini-ai/core/redaction` additionally exports `VALUE_OPENERS` and `SIGNED_QUERY_RE`.
