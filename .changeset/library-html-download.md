---
"@jini-ai/cms": minor
"@jini-ai/admin": patch
---

The Library stores HTML documents, so an Office document exported as HTML can be saved there. An HTML document is a download only: it is always sent as an attachment with `nosniff` and the type `application/octet-stream`, has no preview or public address, and cannot be published.
