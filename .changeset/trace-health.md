---
"@jini-ai/core": patch
"@jini-ai/observability": patch
"@jini-ai/provider-plugins": patch
"@jini-ai/server": patch
"@jini-ai/agent-runtime": patch
---

Report fallback decisions through the error port and expose recorder connections, loss categories and the most recent successful write in readLosses. A burst of identical queued errors can share an occurrence count to leave room for distinct failures. For an isolated test server, verifyObservability from @jini-ai/core/errors/testing checks the saved evidence and recorder isolation.
