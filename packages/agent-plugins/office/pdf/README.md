# Office PDF page

The Office fragment declares this page’s descriptor and lazy client module as assets. The agent-plugins build generates `ui/pdf.bundle.mjs` from `src/mount.tsx`. The shell mounts the PDF list, viewer and signing workspace through `loadPdfPage` in `page.mjs`.

Set `ui.signingAvailable: false` when the host has no signing. The list then shows every file as a normal PDF (no signing badges, signed-copy action or signing wording), and the viewer keeps form filling without the signing controls.

For one PDF without the list, `loadPdfFile()` returns `mountPdfFile({ root, id, title, transport, ui })`, the `PdfFile` component for React hosts, and `createPdfBridge`. `signRoute: true` opens straight on signing. Set `ui.openPdfRoute` so the links to a saved or signed copy reach the host's own routing.

The type declarations take the bridge, UI, view-state and file-sheet types from the host, so they need no other package. With `@jini-ai/office` installed, pass its types: `loadPdfFile<{ bridge: PdfBridge; ui: DocumentsUi; viewState: PdfViewState; fileSheet: ViewerFileSheet<ReactNode> }>()`.

Import the module and call `mountPdf({ root, transport, library, ui })` with the section element, the signed-in host’s tool transport, and its library and UI slots. The transport carries the existing `pdf.*` command IDs and native binary results. A host can pass a `PdfBridge` as `pdf` instead. Call `destroy()` when the page unmounts. The host supplies the React module URLs for `react`, `react/jsx-runtime` and `react-dom/client` so injected components and page hooks use the same runtime.

The host selects a viewer through `ui.bindPdfViewer`. The Office PDF.js browser adapter needs a worker factory and the bridge’s asset loader. The optional `@jini-ai/office/pdf/styles.css` stylesheet uses the Office theme variables. Keep it alongside the font files in the Office package when serving the CSS without a bundler. The page exports English source strings through its components and Spanish translations as `pdfEs` and `pdfsEs`.

Register the manifest’s PDF tool group through `bindPdfToolCommands`, `registerPdfCommands` and `registerPdfAgentCommands` from `@jini-ai/office/pdf/tools`. Route native renderer commands over the authenticated page transport.
