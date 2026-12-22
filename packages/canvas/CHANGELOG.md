## 0.7.44

- Route diagnostics through the shared logger so the log-safety ratchet passes. The `routine-wake-reconcile-failed` log entry now reports the error's class and code instead of its message; the `onError` callback still receives the original error.

- Document the React 18 requirement for the stock Excalidraw adapter. Other Canvas entries retain React 19 support.

- Document the optional UI peer for the sketch and HTML editor entries, including their stock adapters.
- Document the `react-dom` host peer for the opt-in `/annotation-canvas` entry.
- The GrapesJS adapter gets `parse5` from Canvas dependencies. Hosts still install GrapesJS explicitly.

# @jini-ai/canvas

Release entries are generated from Changesets.
