---
"@jini-ai/cms": patch
---

`uploadMedia` holds the content-hash lock until the media row is saved, so the cleanup pass cannot
treat a fresh upload as unused.
