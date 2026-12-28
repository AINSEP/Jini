---
"@jini-ai/platform": patch
---

Stopping a launched agent, or losing its host, now also ends the processes its tools started in their own process groups, such as test runners and their workers.
