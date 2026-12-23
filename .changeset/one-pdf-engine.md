---
"@jini-ai/file-processor": patch
"@jini-ai/cms": patch
---

PDF reading no longer fails when one process also reads PDFs with `pdfjs-dist` (as the
`@jini-ai/office` PDF adapter does). When `pdfjs-dist` is installed, the readers built on unpdf use
it instead of unpdf's bundled copy. It is a new optional peer dependency.
Rendering a page works with either engine. A host that passes unpdf's own canvas factory to that
`pdfjs-dist` should leave it out, since the newer renderer asks it for a method it does not have.
