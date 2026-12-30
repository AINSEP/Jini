---
"@jini-ai/core": patch
"@jini-ai/daemon": patch
"@jini-ai/user-management": patch
"@jini-ai/devops": patch
---

Member delete, disable and enable, export revoke, and newsletter subscription create and import no
longer wait for a prompt nobody can answer. They now set `confirmationNeedsDelegate` beside
`requiresConfirmation`: an executor with an `ExecutionDelegate` asks as before; one without runs the
call, and `applyApprovalPolicy` shows the one card for a class the host asks for (and takes over the
delegate's question, so there are never two).
