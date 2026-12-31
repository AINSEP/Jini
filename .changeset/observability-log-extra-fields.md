---
"@jini-ai/observability": patch
---

The log-file sinks accept `extra`: host fields kept at the top level of a record, redacted, never
replacing a built-in field; `hostLogFields` reads them back. The console tee takes an optional
`formatLine` for the terminal copy, so an app can print structured lines.
