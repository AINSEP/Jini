---
"@jini-ai/daemon": minor
"@jini-ai/registry": minor
"@jini-ai/chat": minor
"@jini-ai/server": patch
---

Embedded assistant host and AG-UI adapter.

- `@jini-ai/daemon`: new `./host` entry (`createAssistantHost`) and `./host/store/json` (durable JSON conversation store). Apps inject their run policy, native runtime, listener and storage; the daemon owns execution, the run-bound delegated tool bridge (a run bearer is bound to the matched route and refused with 401/403 before any lookup) and shutdown. Shared run services (`createDaemonRunServices`) and explicit per-run system-prompt overlays.
- `@jini-ai/registry`: `createMemoryCatalogStoreFactory`, an in-memory backend for the existing tool-catalog builder.
- `@jini-ai/chat`: new `./server/ag-ui` (AG-UI server segment writer), `./server/ag-ui/resume` (one-use resume registry) and `./server/ag-ui/run-input` entries, plus live approval client composition. Neutral chat contracts are unchanged; an empty stream still rejects with the retry copy.
- `@jini-ai/server`: the standalone kernel reuses the daemon run services and closes every acquired handle when executor construction fails. No public API change.
