---
"@jini-ai/core": patch
---

Document that the `spends-money` member of `AgentToolSideEffect` (added in 0.7.43) needs an entry in every exhaustive `Record` or `switch` an app keys on that union, with an explicit approval before the tool runs.
