---
"@jini-ai/core": patch
---

Redaction now masks secrets written inside JSON-escaped text (`{\"password\":\"…\"}`, `Bearer \"…\"`) and credentials in URLs written with `\/` or percent-encoding. A URL match no longer runs into the text after it, and times, byte sizes and integer limits are no longer masked as phone or card numbers.
