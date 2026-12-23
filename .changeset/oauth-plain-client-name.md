---
"@jini-ai/oauth": patch
---

Client registration sends a plain client name (letters, numbers, spaces and hyphens), so providers that refuse other characters accept it. A refused registration now carries the provider's masked reason on the error's `failure` record.
