---
"@jini-ai/office": patch
---

PDF signing batches can now fill another signer's ordinary dates, such as a date of birth. Only another signer's signing-date box is still refused, and "Date of signing" and "Date of signature" now count as signing dates. Without a saved signature, a draft that names exactly one signer accepts a date given for them; nothing is dated automatically in that case.

The viewer's signing edit command is now marked as a bulk, human-signature step, signing images over 4096 pixels on either side are refused, and the `pdf.find_text` and `pdf.export` descriptions match what the commands do. `StaleInverseError`, `pdfMime`, `pdfDraftSource` and `pdfSignedSource` are exported from `@jini-ai/office/pdf/signing`, and the `PdfPageReader` type from `@jini-ai/office/pdf/tools`.
