---
"@jini-ai/office": patch
---

Size the columns of an imported XLSX that carries no column widths from its header and values, up to 400 pixels, as a CSV import already does. Long headers are no longer cut off. A file that states any column width, or a default width, keeps its own.
