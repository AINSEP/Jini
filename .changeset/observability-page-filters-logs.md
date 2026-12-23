---
"@jini-ai/observability": patch
"@jini-ai/core": patch
"@jini-ai/provider-plugins": patch
"@jini-ai/cms": patch
---

The observability page keeps a filter's select and choices when it goes back to "All", offers every job state, and narrows AI runs by result (`outcome` on `AiRunsQuery`). Server logs honour the end of the time range (`untilIso`), and an opened error shows its log lines, or those logged around the same time, labelled as such.
