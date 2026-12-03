---
"@jini-ai/commerce": minor
"@jini-ai/daemon": minor
---

Place commerce and daemon SQL persistence behind their repository and store ports. Commerce adds `./catalog/sql` and the neutral `CommerceStorefrontRepoPort`. Daemon adds `./host/store/sql`, `./routines/sql`, `./store/agent-sessions/sql` and `./store/event-log/sql`. Existing adapter subpaths continue to resolve. Daemon drops its unused runtime dependency on `@jini-ai/db`.
