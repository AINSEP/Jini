# `@jini-ai/sandbox`

Bounded Node worker execution for hosts that supply worker entry paths, codecs,
scheduling and resource budgets. Each call gets a fresh worker.

- `@jini-ai/sandbox/node-worker` exposes the worker factory, strict timeout parser,
  `runInWorkerSandbox` and `renderInWorkerSandbox`.
- `@jini-ai/sandbox/node-worker/per-call-runner` composes the per-call runner with
  host-supplied timeout policy, environment and result decoding.

The unused E2B workspace adapter and its provider-only core were retired. Their source,
behavior and restoration commands are recorded in [the cut log](../../development/cut-log/w2-139.md).
The legacy E2B SDK dependency declarations remain because this cut prohibits dependency changes.
