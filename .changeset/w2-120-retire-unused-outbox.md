---
"@jini-ai/infra": minor
"@jini-ai/integrations": minor
---

Retire the unused fenced outbox, conformance/reference adapter, subscriber-ledger and processed-event
guard APIs, and independent serial pump. The live outbox worker and drainer retain retry, timeout,
lease, optional claim-token and shutdown behavior. Hosts continue to own side-effect deduplication.

Remove the unused integrations aliases `ApiConnectionConnectStatus` and `ConnectionBudgets`.
The result contract remains available from `@jini-ai/core/contracts/site/integrations-api-connections`;
budget callers can infer the return of `createConnectionBudgets`.

Consolidate duplicate outbox/core contracts and API-connection setup, object validation, shared
issuing-context types, attempt checks, reconnect writes and OAuth deadline/audience options.
See `development/cut-log/w2-120.md` for retirement evidence and source restoration commands.
