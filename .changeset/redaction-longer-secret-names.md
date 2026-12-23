---
"@jini-ai/core": patch
---

Secret redaction now also masks the value when a secret label is the last part of a longer name (after `_` or `-`, or a camel-case step), recognizes secret access key names, and masks the whole of a value wrapped in escaped quotes. Ordinary names and values are left as written.
