---
'@jini-ai/agent-runtime': patch
'@jini-ai/chat': patch
---

When an agent cannot connect to an HTTP or SSE tool server, the reply now says which servers were left out. The chat also shows the existing notice for a tool server that did not load.
