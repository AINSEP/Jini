---
"@jini-ai/office": patch
---

Inserting a document image from a web address is now limited to 10 MB. A host can provide `imageSource.readLink(url)` to read the address itself and decide which ones are allowed. The form's labels and status messages go through the editor's `translate`.
