---
"@jini-ai/cms": patch
---

The admin "resend confirmation" route answers `delivered: false` when the subscriber has no directory contact, so nothing was sent. A change to the media storage setting (or its saved connection) now applies to the next media operation without a restart. Files already stored with the previous provider are not migrated.
