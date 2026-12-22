---
"@jini-ai/agent-runtime": patch
"@jini-ai/chat": patch
---

A brief provider outage or rate limit is no longer reported as "Not logged in" because the same output mentions authentication, so the reply is retried. A real sign-in stop now also shows the CLI's own line.
