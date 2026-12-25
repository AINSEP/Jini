---
"@jini-ai/server": patch
---

`stop()` on the local daemon now stops the runs its built-in agent executor is still driving, waits up to `runStopTimeoutMs` (default 4000) for them, and records each as failed and resumable, the same way a restart records an unfinished run. Before, a one-shot agent CLI kept working until the process exited. Runs with no executor behind them are not waited for.
