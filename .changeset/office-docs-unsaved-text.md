---
"@jini-ai/office": patch
---

Saving or exporting a document no longer saves unsaved editor text when the host's `ownsDraft` says it is not the caller's. A host that does not provide `ownsDraft` behaves as before.
