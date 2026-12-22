---
"@jini-ai/agent-plugins": minor
---

Deleting a schedule is now its own tool, `scheduler_delete`, marked destructive because the run history goes with it. `scheduler_cancel` only stops a run and requires `runId`. A host that lists tool names must add `scheduler_delete`.
