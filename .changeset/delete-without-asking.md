---
"@jini-ai/core": minor
"@jini-ai/daemon": minor
"@jini-ai/integrations": patch
---

A new agent behavior switch, `allowDeleteWithoutAsking` (off by default), lets a person turn delete approval cards off: for every agent's own shell and file deletes, and for app tools' delete cards. Only a person can turn it on. Payment and send cards are unaffected, and unattended runs still refuse deletes. Cards that only a person may answer, access changes, database migrations and page clicks still ask.

Hosts: pass `deletesWithoutAsking` to `createToolExecutor` (or `createAssistantToolExecutor`) to apply the switch to app tools' delete cards. A host that builds `AgentBehaviorSettings` itself must add the new key.
