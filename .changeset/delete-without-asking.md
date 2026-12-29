---
"@jini-ai/core": minor
"@jini-ai/daemon": minor
"@jini-ai/integrations": patch
"@jini-ai/mcp": minor
---

A new agent behavior switch, `allowDeleteWithoutAsking` (off by default), lets a person turn delete approval cards off: for every agent's own shell and file deletes, and for app tools' delete cards. Only a person can turn it on. It also holds for scheduled and other unattended runs: with it on, their deletes run, and no run is refused for lack of a delete card. Payment and send cards are unaffected. Cards that only a person may answer, access changes, database migrations and page clicks still ask.

Hosts: pass `deletesWithoutAsking` to `createToolExecutor` (or `createAssistantToolExecutor`) to apply the switch to app tools' delete cards. A host that builds `AgentBehaviorSettings` itself must add the new key. A host with its own `PersonalToolApprovalPort.approveUnattended` now receives `{ deletesWithoutAsking: true }` as a second argument while the switch is on, and should then approve a call that only deletes.
