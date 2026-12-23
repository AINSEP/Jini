---
"@jini-ai/core": patch
"@jini-ai/provider-plugins": patch
---

`readTraceSpans({ path }, { traceId, limit })` returns the spans of one trace, oldest first, as
`{ spans, truncated }`, for a drill-down from a timing report. Readers from `createTraceTimingsReader` have it
as `readTraceSpans`; it is optional on `TraceTimingsReader`. It applies no time window.
