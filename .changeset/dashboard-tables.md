---
"@jini-ai/core": minor
"@jini-ai/ui": minor
"@jini-ai/chat": minor
---

Tables now share one dashboard style. `native.data-table`, `shadcn.data-table`, the charts data-table fallback, artifact markdown tables and chat markdown tables all use the one stylesheet in `@jini-ai/ui/interactive-ui.css` (also exported as `DATA_TABLE_STYLES`). Each table sits in a rounded, bordered frame that scrolls inside itself, with a sticky header in muted 12px type on a light tint, hairline row dividers, a subtle row hover, right-aligned tabular numbers, and long text cut off with an ellipsis and a `title` holding the full value. Colours come only from theme tokens; a scope can set `--jini-table-bg`, `--jini-table-text`, `--jini-table-muted`, `--jini-table-border`, `--jini-table-radius`, `--jini-table-max-height` (default 32rem), `--jini-table-cell-max-width` (default 16rem), `--jini-table-font` and `--jini-table-focus`. Components inject the stylesheet themselves (`ensureDataTableStyles`, exported with `DATA_TABLE_STYLES` from `@jini-ai/ui` and `@jini-ai/ui/interactive-ui`), so a host needs no extra CSS import.

Data tables format typed numbers with thousands separators and pad each numeric column to the same fraction digits (at most 2, never rounding), so decimals line up. Markdown tables right-align written-number columns without rewriting the text. `native.data-table` and `shadcn.data-table` accept an optional `totals` row (a record keyed like `rows`), drawn bold and pinned to the bottom. The chart spec accepts an optional `totals` record for the same row in the data-table fallback. The shadcn primitives add `TableFooter`. Chat's "Expand table" button now also appears when a long table scrolls vertically.

`@jini-ai/core/text` adds `isNumericCellText`, `numericTextColumns`, `formatTableNumber`, `tableColumnFractionDigits`, `tableCellTitle`, `isEmptyCellText`, `TABLE_CELL_TITLE_MIN_LENGTH` and `TABLE_COLUMN_MAX_PADDED_FRACTION_DIGITS`. `@jini-ai/ui/interactive-ui` adds `tableCellDisplay`, `tableTotalsCells`, `numericColumnFractionDigits`, `tableCellProps`, `useDataTableStylesRef` and `TOTALS_ROW_LABEL`.

Hosts that styled `.jini-md-table` or `.jini-md-table-wrap` themselves (padding, borders, backgrounds) should drop those overrides; set the `--jini-table-*` tokens instead.
