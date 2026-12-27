# `@jini-ai/sandbox` source map

| File | Holds |
| --- | --- |
| `src/node-worker.ts` | Worker ports, refusing and queued capacity, `runInWorkerSandbox`, Node factory and scheduler. |
| `src/node-worker/per-call-runner.ts` | One fresh worker per request, with optional shared capacity and per-call cancellation. |
| `src/browser-worker/` | Browser worker entry. |

The queued capacity (`createQueuedWorkerCapacity`) was written here; it has no extraction source.
It holds its slot under the same rule as the refusing one: until the worker exits or termination
completes. A worker that never does either keeps its slot, so waiters rely on their abort signal.
