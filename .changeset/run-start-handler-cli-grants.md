---
"@jini-ai/daemon": minor
---

`createDefaultRunStartHandler` now forwards `cliParity` and `nativeToolAccess` from `resolveRunInput` to the agent
executor, so a host using the default handler can give a run Full CLI access.
