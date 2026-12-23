---
"@jini-ai/cookie-consent": patch
---

Retry loading the consent policy on the next request if no policy has loaded yet. Concurrent requests share one read.
