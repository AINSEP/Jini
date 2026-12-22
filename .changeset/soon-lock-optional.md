---
"@jini-ai/cms": minor
"@jini-ai/devops": minor
---

Hosts without a "Soon" plugin lock no longer need to supply one. `findSoonAgentPlugin` and `soonCatalog` (site import) and `isError.notReady` (agent plugin set-enabled) are optional and deprecated. Hosts that pass them behave as before.
