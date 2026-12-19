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

