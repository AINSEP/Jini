---
"@jini-ai/capability-providers": patch
"@jini-ai/chat": patch
"@jini-ai/daemon": patch
"@jini-ai/devops": patch
"@jini-ai/plugins": patch
---

Contain routine scheduling, assistant turn cleanup, child process I/O, and media task failures. Correlate assistant start and media task errors with their incident references. Report exhausted run-stream failures, isolate realtime subscribers, report provider revision outages without replaying healthy siblings, and continue import expiry after a diagnostic failure.
