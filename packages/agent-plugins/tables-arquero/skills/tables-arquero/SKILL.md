---
name: tables-arquero
description: Analyze my CSV, summarize spreadsheets, filter rows, group by columns, prepare grouped values for a pivot, and calculate conversion rate by month.
---

For a chat upload, use its opaque ID as `jiniAttachmentId`. For a small existing dataset, pass `table: {columns: [...], rows: [[...]]}`, with each row in column order.

- Use `table_describe` for exact headers, types, counts, nulls, and numeric statistics.
- Use `table_parse_csv` for a preview of the attachment. Auto-detection supports comma, semicolon, tab, and pipe. Supply `delimiter` if the source is ambiguous.
- Use `table_aggregate` with `by` and `measures`. For example, group by `["Region", "Month"]` and supply `[{"name":"Total","op":"sum","column":"Sales"}]`. Omit `by` for a whole-table total. Count needs no column.
- Use `table_filter` with conditions such as `[{"column":"Sales","op":"gt","value":100}]`. All conditions must match. Null tests use `isnull` or `notnull`.
- Use `table_derive` with `derivations`. A calendar bucket can be `{"name":"Month","fn":"month","column":"Date"}`. For rates, use `{"name":"Rate","expr":{"op":"pct","args":[{"col":"Orders"},{"col":"Visits"}]}}`. Arithmetic supports `add`, `sub`, `mul`, `div`, `pct`, and `prev` for the previous row in input order. Blank operands and zero divisors produce null.

For conversion rate by month, first group by month and sum orders and visits, then derive the percentage from those sums. If you need a calendar bucket first, derive it before grouping. Pass the returned columns and rows as the next tool's inline table only when `truncated` is false. Otherwise, choose a smaller source before chaining. Use the original attachment ID for independent analyses of the full input.

Input limits default to 2 MiB and 20,000 data rows. Previews default to 100 rows and also have a byte cap. Operators can configure `TABLES_MAX_BYTES`, `TABLES_MAX_ROWS`, and `TABLES_MAX_OUTPUT_ROWS` in the MCP server environment.
