---
'@jini-ai/core': minor
'@jini-ai/observability': minor
'@jini-ai/provider-plugins': minor
---

`createStartupStepRecorder` (from `@jini-ai/observability/server`) saves an AI run's start-up stages under
that run's trace; give it to the agent executor's `startupSpanSink`. `FinishedOperation` gains an optional
`traceId`, which the SQLite trace port honors when there is no `traceparent`.
