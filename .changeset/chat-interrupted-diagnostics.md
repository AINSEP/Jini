---
"@jini-ai/chat": patch
---

Use a plain reason for interrupted chat attempts when saved diagnostics contain only CLI startup output or raw event data. When a saved failure frame carries an error message, show that message without the surrounding event JSON.
