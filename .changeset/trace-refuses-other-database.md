---
"@jini-ai/provider-plugins": patch
---

The SQLite trace store refuses a file that holds another program's tables, instead of adding trace tables
to it. The failure has the code `sqlite_trace_not_a_trace_file` and reaches `onFailure`. New, empty and
older trace files open as before.
