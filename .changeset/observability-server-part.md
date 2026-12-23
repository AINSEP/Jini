---
"@jini-ai/diagnostics": minor
---

New entry `@jini-ai/diagnostics/observability/server`. `createObservabilityServer` opens the store through the passed
opener (capture is `'metadata'` unless asked), refuses a store that applies another `errorText` than asked, samples the
process's memory and processor use, saves event-loop freezes, and returns the recorder, reader, crash reporter, clear
and close.
