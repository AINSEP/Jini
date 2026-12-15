---
"@jini-ai/ui": patch
"@jini-ai/core": patch
---

Fix the charts data-table fallback staying visible beside a mounted chart: `.jini-ui-data-table-frame` (and the pagination bar) now honour the `hidden` attribute (regenerated `DATA_TABLE_STYLES` in `@jini-ai/core`).
