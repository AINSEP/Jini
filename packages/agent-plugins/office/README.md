# Office

Office ships one page fragment and a workspace-bound read tool group for Docs and
Spreadsheets. The other groups reserve page and adapter entry points. Hosts
provide the editors, presenter, viewer, signing UI and other piece adapters as
they adopt them.

## Mount a page

Serve `/api/agent-plugins/pages/office` with
`@jini-ai/http-kit/agent-plugin-pages`. Use `readAgentPluginHtmlFragment` and
`readAgentPluginAsset` from `@jini-ai/agent-plugins/html-fragment` for the
manifest entry and its declared assets. Use the host's current user session to
authorize the workspace and invoke plugin tools.

Mount the returned fragment and import its declared `ui/office.js` URL.
Pass its `.jini-office` section to `mountOffice`. In a bundler, the same
entry lives at `@jini-ai/agent-plugins/office/ui/office.mjs`.

```js
const office = mountOffice({ root, invoke }, {
  locale,
  translate,
  initial: { piece: 'docs' },
  loaders: { docs: () => import('./office-docs-adapter.js') },
});
await office.ready;
await office.open('docs', 'editor', { ref });
office.destroy();
```

A loader receives `{ route, signal }` and returns an adapter with
`mount({ root, route, signal, locale, t, invoke, open })`. Mount may return a
cleanup function, synchronously or asynchronously. Use the abort signal for
pending work. The route includes the piece, view and optional host-owned params.
`open` works within the mounted fragment so the host can own the URL. A missing
loader renders a coded status at the page boundary. Pass `disabledPieces`
to omit pieces from the shell or supply the initial route used by the host.

Each group exposes its page descriptor under `@jini-ai/agent-plugins/office/`
followed by `docs`, `spreadsheets`, `slides`, `pdf`, `export`, `notes` or
`stickies`. The manifest lists the views and local tools for each group. Compose
the existing Spreadsheets analysis and DuckDB modules and Slide Design guidance
at the host boundary when those features are enabled.

## Bind the catalog tools

Load `jini-agent-tools.json` with the lifecycle's
`defineAgentPluginToolContribution`. Before syncing the workspace projection,
bind the Office modules with `item.module.withWorkspace({ catalog })` and
retain the original loaded item metadata. The catalog implements
`list({ piece, search, trash, signal })` and returns the rows the host exposes
for that workspace. The runtime validates the tool inputs and namespaces the
local `doc_list` and `sheet_list` IDs. Omit descriptors for disabled groups
when composing the workspace projection. The browser adapter's `invoke` uses
the existing authenticated plugin tool bridge.

## Appearance

Load the served `ui/styles.css` asset or import
`@jini-ai/agent-plugins/office/styles.css` for the default shell chrome. The
host may override `--jini-office-*` variables on the mount or an ancestor.
Defaults fall back to Jini's shared UI tokens. Hosts can style the stable
`jini-office`, `jini-office-tabs`, `jini-office-tab` and `jini-office-page`
classes and the `data-office`, `data-piece`, `data-view` and
`data-selected` attributes directly. For a host using the shared look
controller from `@jini-ai/agent-plugins/plugin-ui`, apply the controller to
the fragment wrapper. The shell works without a stylesheet.

## Slides

The Office shell loads Slides on demand through its existing page slot when the host provides `invoke`. Open an editor with `office.open('slides', 'editor', { ref })` or start its presenter or audience view with `office.open('slides', 'presenter', { ref, slideId })`. Use the host's authenticated user session so the editor receives full snapshots and native byte replies. The declared Slides stylesheet is optional.

Use `registerSlidesTools` from `@jini-ai/office/slides/tools` with the existing executor, host session policy, storage, asset resolution, and capture ports. Agent calls retain the compact result projections. The host can supply Library file picking, an annotation canvas, a fullscreen binding, and `renderStructured` from the optional React renderer. Provide `renderDeck` as `renderStructured` to retain editable shapes and text in PowerPoint. The browser mount also accepts a host export handler that returns already rendered file bytes.

Use `@jini-ai/office/slides/styles.css` in a direct React mount, or load the fragment's declared stylesheet through the plugin page loader. Override `--jini-office-slides-cover-bg`, `--jini-office-slides-cover-ink`, `--jini-office-slides-cover-accent`, and `--jini-office-slides-dialog-scrim` at the Slides root.
