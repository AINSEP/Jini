---
"@jini-ai/core": minor
"@jini-ai/observability": minor
"@jini-ai/provider-plugins": minor
"@jini-ai/agent-plugins": patch
---

Show which process is growing in memory: a new optional `readProcessMemory` read, with a route, the `observability_read_process_memory` tool and a "Memory growth" list on the Resources tab. It has one row per process and compares its lowest early and late readings for total memory, the JavaScript heap, external memory, buffers and SQLite. The resource series also gives the lowest reading of each stretch.
