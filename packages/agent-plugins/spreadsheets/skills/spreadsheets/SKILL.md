---
name: spreadsheets
description: Analyze CSV, TSV, XLS, XLSX and JSON chat attachments with spreadsheet tools. Use for tabular questions, summaries, joins, pivots and export.
---

Use `spreadsheet_load` with the opaque `jiniAttachmentId` from the current chat, including its `attachment:` prefix. Use `spreadsheet_describe` for exact column names and inferred types before writing a recipe. Call `spreadsheet_tables` to choose among loaded tables.

Use `spreadsheet_query` to preview up to 200 rows. Use the returned `nextOffset` as `offset` with the same query to read the next page. Use `spreadsheet_export` with the same recipe to return CSV or JSON content. For a chunked download, call `spreadsheet_export` with the returned `exportId` and `offset: nextOffset` and concatenate the chunks in order.

Inspect a single granted attachment directly with `spreadsheet_describe` and `jiniAttachmentId`. For XLS and XLSX, choose the worksheet by its exact name. Use recipe steps for the default Arquero path. If the optional SQL adapter is available, pass one read-only SQL statement over `sheet` and use `spreadsheet_export` with `format: "csv"` to download the complete bounded result.

See [recipe examples](references/recipes.md) for filters, formulas, groups, joins and pivots.
