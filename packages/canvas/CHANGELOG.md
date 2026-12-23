## 0.7.47

- The optional props of the document editors accept `undefined`, so projects with `exactOptionalPropertyTypes` can pass a value that may be missing.

- An image that finishes loading after the document editor closed is dropped, and the image reader releases its stream.

- The document editors fit a narrow window: under 560px the less used buttons move into "More tools", and menus and the slash menu stay inside the window.

- The document editor keeps font, size and text color when saved HTML is reopened. Before, they were dropped on load and lost for good on the next save.

- The interactive HTML editor turns GrapesJS telemetry off. It was on by default and, away from localhost, sent usage data to app.grapesjs.com.

## 0.7.44

- Route diagnostics through the shared logger so the log-safety ratchet passes. The `routine-wake-reconcile-failed` log entry now reports the error's class and code instead of its message; the `onError` callback still receives the original error.

- Document the React 18 requirement for the stock Excalidraw adapter. Other Canvas entries retain React 19 support.

- Document the optional UI peer for the sketch and HTML editor entries, including their stock adapters.
- Document the `react-dom` host peer for the opt-in `/annotation-canvas` entry.
- The GrapesJS adapter gets `parse5` from Canvas dependencies. Hosts still install GrapesJS explicitly.

# @jini-ai/canvas

Release entries are generated from Changesets.
