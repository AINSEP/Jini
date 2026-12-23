---
"@jini-ai/provider-plugins": patch
"@jini-ai/diagnostics": patch
"@jini-ai/core": patch
---

Timing reports, the slowest-span list and their examples now read the last 24 hours unless `since` is
given (`since: 0` reads everything), use an index on span start times, and a report ranks at most the
newest 200,000 rows, setting `truncated` when it left some out.
