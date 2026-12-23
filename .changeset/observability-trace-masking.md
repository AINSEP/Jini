---
"@jini-ai/provider-plugins": patch
---

The SQLite trace store masks every text of a saved error the same way (label, level, code, details and
attributes now lose the home folder too), and also masks AI error codes, budget run ids, a crash
report's own secrets in its ids, and stack frame addresses before their scheme is cut off.

`errorText` now has no default: unset follows `capture`, and a given `type` wins over `full` capture.
A `type` already saved by the settings form therefore applies in full capture as well.
