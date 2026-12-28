# Spreadsheets

Spreadsheets is a Jini agent plugin for analyzing chat attachments with Arquero. Enable the plugin and its stdio MCP server in your workspace. Attach a CSV, TSV, XLS, XLSX or JSON file in chat and pass its opaque ID as `jiniAttachmentId` to `spreadsheet_load`.

The generic federation transport checks the current run's attachment grant and passes the file bytes as MCP metadata on that call. The server accepts no filesystem path or URL. Tables are held in the workspace connector's MCP process and are cleared on restart. Loading the same name replaces that table after a successful parse.

CSV and TSV use the first row as headers. Detection supports comma, semicolon, tab and pipe. For XLS and XLSX, pass an exact worksheet name with `sheet` or omit it for the first worksheet. Row 1 supplies the headers and formula cells use their cached values. JSON accepts an array of row objects. The plugin accepts up to 100 MiB per attachment by default, 1,000,000 data rows, 16,384 columns, and 32 loaded tables. XLSX expansion is capped at 1 GiB. XLS requires the optional `@e965/xlsx` peer resolvable from the connector runtime. Numeric columns retain leading-zero identifiers as text.

## Tools

| Tool | What it does |
| --- | --- |
| `spreadsheet_load` | Load the granted attachment into an optional `table` name. |
| `spreadsheet_tables` | List loaded names and row counts. |
| `spreadsheet_signals` | Rank columns by how well each one alone predicts a target column, with correlation and lift per value. |
| `spreadsheet_describe` | Inspect worksheet names, the selected sheet, headers, inferred types, row count, sample rows and column statistics. |
| `spreadsheet_query` | Run up to 12 steps and return up to 200 result rows per page, total row count, and `nextOffset` when another page is available. |
| `spreadsheet_export` | Return `fileName`, `mediaType`, `data`, and `rowCount` as CSV or JSON. Pass the preview recipe to export the same result. |

Omit `table` when exactly one is loaded. Describe, query and export also accept `jiniAttachmentId` with an optional Excel `sheet` for a single operation on a granted attachment. An empty recipe pages through the original table. Repeat the same query with `offset` set to the returned `nextOffset` until it is absent. Export accepts up to 1,000,000 rows and 100 MiB and returns an error for larger results. Large files are returned in chunks. Call `spreadsheet_export` with the returned `exportId` and `offset: nextOffset`, then concatenate the text chunks in order. The plugin page assembles the download automatically. A connector retains its latest chunked export for five minutes after its last activity. CSV neutralizes formula-shaped text when opened in spreadsheet software.

## SQL and downloadable results

Recipes use Arquero by default. With the selected SQL engine's optional peer available to the connector process, pass `sql` instead of `steps` to query the selected worksheet as the table `sheet`. Quote column names returned by `spreadsheet_describe`. The adapter accepts one read-only statement and returns up to 100 rows per page with a truncation flag and `nextOffset`. Use a stable `ORDER BY` for SQL paging. The connector's default SQL adapter uses an isolated, in-memory SQLite database with the `better-sqlite3` peer.

To download a complete SQL result, pass the same `sql` to `spreadsheet_export` with `format: "csv"` and an optional `fileName`. Exports reject partial results and enforce the 1,000,000-row and 100 MiB output limits. The plugin page downloads returned CSV content.

For host composition, `@jini-ai/agent-plugins/spreadsheets/analysis` exports the `TableQueryEngine` type, its compatibility alias `SheetAnalysis`, and the default Arquero implementation. The host can inject an optional `TableQueryEngine<string>` for SQL via `createSpreadsheetEngine({ sqlAnalysis })`. SQL adapters must enforce read-only queries, cancellation, and bounded results. Import `createSqliteAnalysis` from `@jini-ai/agent-plugins/spreadsheets/sqlite` to supply an optional SQL adapter. For an installed MCP copy, make the native peer resolvable from the connector's server file.

## Recipe examples

Each recipe entry has one key. Column names come from `spreadsheet_describe`.

| Step | Example |
| --- | --- |
| Filter | `{"filter":[{"column":"Channel","op":"eq","value":"Email"}]}` |
| Derive | `{"derive":[{"name":"Rate","expr":{"op":"pct","args":[{"col":"Orders"},{"col":"Visits"}]}}]}` |
| Roll up | `{"aggregate":{"by":["Channel"],"measures":[{"name":"Orders","op":"sum","column":"Orders"}]}}` |
| Join | `{"join":{"table":"products","left":"SKU","right":"SKU","kind":"left"}}` |
| Pivot | `{"pivot":{"index":["Channel"],"columns":"Month","value":"Orders"}}` |
| Sort | `{"orderby":[{"column":"Orders","desc":true}]}` |
| Limit | `{"limit":10}` |
| Select | `{"select":["Channel","Orders"]}` |

Filters support `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `notin`, `contains`, `isnull`, and `notnull`. Conditions are combined with AND. Derive supports JSON expressions with `add`, `sub`, `mul`, `div`, `pct`, and `prev`, date parts (`year`, `month`, `day`, `week_start`), and `baseline` using a `value` column and a `where` match. Missing values and division by zero produce blanks. Aggregate supports `sum`, `mean`, `median`, `min`, `max`, `distinct`, and `count`. An empty `by` rolls up the whole table. Joins support `inner` (default) and `left`; repeated headers receive suffixes and blank keys do not match. Pivots sum duplicate cells and cap the spread at 30 columns.

## Page and development

The authenticated generic plugin page route serves the manifest's HTML fragment and its declared CSS and JS assets. Use `/api/agent-plugins/pages/<workspace-plugin-id>`. The page module exports `mountSpreadsheets({ root, invoke })` for the host's tool bridge. It lists loaded tables, previews recipes, and downloads CSV results.

From the repository root, run `corepack pnpm --filter @jini-ai/agent-plugins build` before launching the server or packing the plugin. The build emits a portable server for installation outside the package's dependency tree. After changing published plugin files, regenerate the catalog with `corepack pnpm --filter @jini-ai/plugin-catalog generate`.

The table and recipe modules are adapted from the Apache-2.0 [Open-Marketing reference](https://github.com/AINSEP/Open-Marketing/pull/52) at commit `5b520b6b2dc5ebda964570d70cb6c9562b941a5f`.

To opt into DuckDB for SQL, install the optional `@duckdb/node-api@1.4.5-r.1`
peer where the connector can resolve it and set `SPREADSHEET_SQL_ENGINE=duckdb`
in the connector environment. A composed host can instead use
`createDuckDbAnalysis` from `@jini-ai/agent-plugins/spreadsheets/duckdb` as
`sqlAnalysis`. Recipe queries continue to use Arquero. DuckDB accepts one
read-only query and runs it in a memory-only worker with external access and
extension loading disabled.
