---
"@jini-ai/office": minor
"@jini-ai/agent-plugins": minor
---

Spreadsheet commands for what a person can do in the editor: cell borders, text rotation, custom number
formats and decimal places, copy, move and drag-fill, sorting by several columns, choosing filter values,
duplicating, hiding, showing and coloring tabs, reading formatting back, and charts with several series,
more chart types, edit and removal. XLSX export keeps borders, rotation, tab color, hidden tabs and charts.
Moving, filling and borders run on the grid engine, so the host needs the `@univerjs` spreadsheet packages
installed for those three.
The office agent plugin now offers the spreadsheet editing commands (`sheet_read_range`, `sheet_format` and
others) once the host binds them with `bindSpreadsheetTools`.
