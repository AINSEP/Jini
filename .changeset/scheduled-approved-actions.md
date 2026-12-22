---
"@jini-ai/core": patch
"@jini-ai/daemon": patch
---

A schedule can carry `grants.actions`, the exact tool calls its owner approved up front. A scheduled run makes each listed call once without another confirmation card. A different tool or input, a repeated call, a payment, an access grant, a manual run and an interactive run all still ask. An agent needs the owner's approval to add these actions, or to change the job, prompt or schedule they belong to. Hosts forward the new `RoutineJobContext.actionGate` on the run's `RunRef`, next to `scheduled` and `spendGate`.
