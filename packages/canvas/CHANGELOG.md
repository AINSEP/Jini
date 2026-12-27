## 0.7.59

- Keep loading and focusing documents silent, and save the final paragraph only when it is part of the document. The caret remains available below the final block so editing can continue there.

## 0.7.58

- Move a screen element before, after, or inside another handled element using the current board revision. Add unique handles to existing markup through the parse5 adapter.

- Refresh Mermaid to 11.16.1 for the optional diagram rendering integration. Hosts with pinned resolutions should refresh the diagram dependency in their lockfile.

- Support host-owned Canvas root IDs and expose a custom view store and tools that validate separate approved bindings and preserve approvals during revision-checked rebases.

- Refresh `es-toolkit` to 1.53.1 in the bundled chart provider. Hosts using the optional diagram integration should refresh their lockfile to pick up `es-toolkit` 1.53.1 or later in the 1.x line through Mermaid.

## 0.7.50

- Adding a note, arrow or box now accepts as much text as editing one does. It was capped at 240 characters.

- Export the HTML editor source range adapter from the lightweight parse5 entry so hosts can find opening tags before loading the editor.

## 0.7.48

- Keep each settings field associated with its own label, hint and validation message.

- Add `@jini-ai/canvas/settings-form`: `SchemaForm` draws editable fields from a JSON Schema, including lists of objects and values that may be empty. Hosts can supply sub-schemas, extra validation and a data-binding port.

- The page editor's component settings are now fields drawn from the component's schema, replacing the "Properties JSON" box. Apply changes only what the person touched. Properties that accept `{ path }` offer the page's data, or the host's own `dataOptions`. New: `CanvasNodeSettings`, `canvasPropsSchema`, and the `dataOptions`, `schemaFor` and `onDraftChange` editor ports.

- The interactive HTML editor no longer adds a Font Awesome stylesheet from cdnjs.cloudflare.com to the page; nothing in the editor used it. A page that relied on that stylesheet must now load it itself.

- Update HTML parsing and serialization to parse5 8.1.1.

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
