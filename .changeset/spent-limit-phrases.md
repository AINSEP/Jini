---
"@jini-ai/agent-runtime": patch
"@jini-ai/chat": patch
---

Recognise "You've hit your limit", "hit your weekly limit" and similar wordings as a spent limit:
they are now classified as `RATE_LIMITED`, and durable recovery does not retry them. Rate and
request throttles stay retryable.
