---
"@jini-ai/office": patch
---

Writing a value into a cell hidden under a merged range is now refused with the range named, instead of failing later at export. Appended rows land below a merge that reaches past the last filled row.
