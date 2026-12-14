---
"@jini-ai/core": minor
"@jini-ai/ui": minor
"@jini-ai/chat": minor
---

Tables now share one dashboard style. `native.data-table`, `shadcn.data-table`, the charts data-table fallback, artifact markdown tables and chat markdown tables all use the one stylesheet in `@jini-ai/ui/interactive-ui.css` (also exported as `DATA_TABLE_STYLES`). Each table sits in a rounded, bordered frame that scrolls inside itself, with a sticky header in muted 12px type on a light tint, hairline row dividers, a subtle row hover, right-aligned tabular numbers, and long text cut off with an ellipsis and a `title` holding the full value. Colours come only from theme tokens; a scope can set `--jini-table-bg`, `--jini-table-text`, `--jini-table-muted`, `--jini-table-border` and `--jini-table-radius`.

Data tables format typed numbers with thousands separators. `native.data-table` and `shadcn.data-table` accept an optional `totals` row (a record keyed like `rows`), drawn bold and pinned to the bottom. The chart spec accepts an optional `totals` record for the same row in the data-table fallback.

`@jini-ai/core/text` adds `isNumericCellText`, `numericTextColumns`, `formatTableNumber`, `tableCellTitle`, `isEmptyCellText` and `TABLE_CELL_TITLE_MIN_LENGTH`.
