---
"@jini-ai/agent-plugins": minor
---

The Office PDF page can now show one file without the Library list. `loadPdfFile()` from `@jini-ai/agent-plugins/office/pdf` returns `mountPdfFile({ root, id, title, transport, ui })`, the `PdfFile` component for React hosts, and `createPdfBridge`. The module now ships type declarations for it and for `loadPdfPage`.
