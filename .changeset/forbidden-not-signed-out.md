---
"@jini-ai/agent-runtime": patch
"@jini-ai/chat": patch
---

A request refused with a 403 is no longer reported as "Not logged in" and canceled because the same output mentions authentication. The reply is marked failed and shows the CLI's own line. An explicit sign-in message still counts as signed out.
