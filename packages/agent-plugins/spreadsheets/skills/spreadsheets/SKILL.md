---
name: spreadsheets
description: Analyze CSV, TSV, XLSX and JSON chat attachments with spreadsheet tools. Use for tabular questions, summaries, joins, pivots and export.
---

Use `spreadsheet_load` with the opaque `jiniAttachmentId` from the current chat. Use `spreadsheet_describe` for exact column names and inferred types before writing a recipe. Call `spreadsheet_tables` to choose among loaded tables.

Use `spreadsheet_query` to preview up to 200 rows. Mention truncation when the result indicates it. Use `spreadsheet_export` with the same recipe to return CSV or JSON content.

Inspect a single granted attachment directly with `spreadsheet_describe` and `jiniAttachmentId`. For XLSX, choose the worksheet by its exact name. Use recipe steps for the default Arquero path. If the optional SQL adapter is available, pass one read-only SQL statement over `sheet` and use `spreadsheet_export` with `format: "csv"` to download the complete bounded result.

See [recipe examples](references/recipes.md) for filters, formulas, groups, joins and pivots.
