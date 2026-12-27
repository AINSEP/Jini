# `@jini-ai/sandbox`

Bounded Node worker execution for hosts that supply worker entry paths, codecs,
scheduling and resource budgets. Each call gets a fresh worker.

- `@jini-ai/sandbox/node-worker` exposes the worker factory, strict timeout parser,
  `runInWorkerSandbox` and `renderInWorkerSandbox`.
- `@jini-ai/sandbox/node-worker/per-call-runner` composes the per-call runner with
  host-supplied timeout policy, environment and result decoding.

## Sharing a worker limit

`createWorkerCapacity({ maxConcurrent })` refuses extra calls with `WorkerCapacityError`.
`createQueuedWorkerCapacity({ maxConcurrent, maxQueued })` makes them wait in first-in order:

```ts
const capacity = createQueuedWorkerCapacity({ maxConcurrent: 2, maxQueued: 16 });
const runner = createPerCallWorkerRunner(required, { capacity });
const result = await runner(request, { signal });
```

`runInWorkerSandbox` and `renderInWorkerSandbox` take the same `capacity`, with `signal` in
their options. A full queue rejects with `WorkerCapacityError`; a signal aborted while waiting
rejects with `WorkerCapacityCancelledError`. The signal does not stop a started worker, and the
timeout starts when the worker starts.

The unused E2B workspace adapter and its provider-only core were retired. Their source,
behavior and restoration commands are recorded in [the cut log](../../development/cut-log/w2-139.md).
