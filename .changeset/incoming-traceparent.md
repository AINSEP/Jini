---
"@jini-ai/core": patch
"@jini-ai/http-kit": patch
"@jini-ai/diagnostics": patch
"@jini-ai/provider-plugins": patch
---

Request spans join the trace named by a valid incoming `traceparent` header, and all-zero ids are rejected.
`RequestTrackingOptions` takes an optional `traceparent`, and `traceIdsFromTraceparent` reads one. An
incoming request is recorded even when its header says the caller did not sample it. The OpenTelemetry port
now implements `recordFinished`, so finished work keeps its own start and end times and its named parent; its
span ports take an optional `startTime` and `endTime`.
