---
"@jini-ai/cms": patch
---

Changing the media storage setting no longer hides files already stored: reads the selected provider cannot answer are looked for in local disk and in other providers that still have a saved connection. New writes go only to the selected provider, and nothing is copied.
