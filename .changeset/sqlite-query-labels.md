---
'@jini-ai/core': patch
---

Recorded SQLite queries now name their operation and table when the SQL quotes the table (`"x"`,
backticks or `[x]`), qualifies it with a schema (`main."x"`), or starts with a `WITH` list. A table is
still reported only when the host lists it.
