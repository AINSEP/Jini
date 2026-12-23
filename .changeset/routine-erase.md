---
"@jini-ai/daemon": patch
---

Hosts can erase stored personal text with `RoutineStore.erase({ routineIds, runIds })`: run entries, run summaries and errors, and a deleted routine's name, prompt and job. It runs in one transaction and returns counts.
