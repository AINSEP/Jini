---
"@jini-ai/core": minor
"@jini-ai/daemon": minor
"@jini-ai/admin": minor
---

Scheduled actions can bind a tool and destination while allowing selected content fields to change, up to an approved call limit per run. The shared schedule form shows the content setting, which defaults to on. Turning it off makes changed input require approval again. Scheduled payments with these grants require a spending cap and separate approval for each payment.

Host steps

1. Pass `routineToolContentPolicies` to `RoutineService` for each eligible tool. Supply its explicit destination fields in `targetFields` and its content-only fields in `contentFields`. Include a tool only if its destination is determined by the fixed inputs across all approved calls.
2. Show the shared schedule form or bind your schedule editor to `grants.allowContentChanges`. Treat an absent value as on. Preserve the value when editing other grants.
3. Propose `varyingContent: { fields, maxCallsPerRun }` on each eligible approved action alongside the tool ID and complete reference input. Show the fixed destination, fields that may vary and the call limit before granting approval. Forward the same `actionGate` and `spendGate` on the scheduled run's `RunRef` for each call, including delegated calls and legacy run handlers. Supply a spend ledger for durable payment caps.
