---
'@jini-ai/office': minor
---

The `sheet.add_rows` tool takes optional `keyColumns`. Rows whose key values are already in the worksheet, or repeat within the batch, are skipped and listed in `skippedRows`, so sending the same batch twice adds nothing.
