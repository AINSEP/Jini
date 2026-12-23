---
"@jini-ai/chat": patch
---

An approval answer that may have been delivered is no longer reported as expired or offered for
retry. A resume endpoint sends `APPROVAL_DELIVERY_UNKNOWN_CODE` (exported from
`@jini-ai/chat/server/ag-ui/resume`), either in a failed response body or as a `RUN_ERROR` code; the
approval relay then answers with the new optional `maybeDelivered` copy and
`structuredContent.mayHaveBeenDelivered`.
