---
"@jini-ai/platform": patch
"@jini-ai/devops": patch
---

Importing `@jini-ai/platform/process/supervisor` no longer starts the supervisor or exits the importing process. It only supervises when Node runs it as a script. `@jini-ai/devops` now always installs its `typescript` dependency, which the stale optional peer declaration had stopped npm from installing.
