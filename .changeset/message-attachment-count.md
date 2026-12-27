---
"@jini-ai/daemon": patch
---

A mid-run message no longer refuses more than 10 attachments itself; the attachment store's `maxAttachments` decides.
