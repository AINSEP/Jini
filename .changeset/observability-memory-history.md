---
'@jini-ai/observability': patch
---

The memory growth detector keeps its whole window at any sampling interval. Past `maxSamples` it now folds neighbouring points together instead of dropping the oldest, so sustained growth is reported at the usual 30-second readings.
