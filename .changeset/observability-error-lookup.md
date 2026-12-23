---
"@jini-ai/core": minor
"@jini-ai/observability": minor
"@jini-ai/provider-plugins": minor
"@jini-ai/cms": patch
---

Look up one error by its id. The answer says whether it was found, removed by the age or size limit,
or unknown, and carries the steps of its trace and the evidence saved with it. The page has a "Find by
id" tab under Errors, and the assistant has `observability_read_error`, which adds related server log
lines when `serverLogs` is given. Server logs can be narrowed by `errorId`, `runId` and `traceId`; the
console tee's new `correlate` option puts those ids on each line.
