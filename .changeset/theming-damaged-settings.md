---
"@jini-ai/theming": patch
---

A settings file that cannot be read is now copied to `appearance.damaged-<sha256>.json` before the next save, instead of being overwritten. A custom `AppearanceStore` must accept that key.
