---
"@jini-ai/core": patch
---

Secret redaction no longer slows down badly on large text with many unclosed quotes (such as JSON that was cut short) or many `key=` labels in one unbroken run. What gets masked is unchanged.
