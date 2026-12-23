---
"@jini-ai/daemon": patch
---

A failed agent run keeps the exit code its process reported (`AGENT_EXIT_<n>`) when the runtime named no
more specific cause. A signal name that the operating system does not know is left out of the failure record.
