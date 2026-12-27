---
"@jini-ai/office": patch
---

Preserve original worksheet styling and protection when renamed or reordered tabs are exported to XLSX. Keep saved worksheet IDs unique when adding tabs, and refuse merges that would hide a cell containing an empty string.

Set `allowBrokenReferences` on workbook adapters to allow row and column deletion with `#REF!` in surviving formulas. Pass `{ inPlace: true }` to `patchWorkbook` to edit caller-owned content directly.

Row and column deletion preserves external workbook references and shrinks ranges with both endpoints qualified by the same worksheet. Exported XLSX defined ranges follow saved row and column deletions.
