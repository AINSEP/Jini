---
"@jini-ai/office": patch
---

A tab renamed in the spreadsheet grid now takes a name the workbook accepts: outer spaces are dropped, names are cut at 31 characters, and `\ / * ? : [ ]` become spaces. A number is added when that name is already used.
