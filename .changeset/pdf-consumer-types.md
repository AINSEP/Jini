---
"@jini-ai/agent-plugins": patch
---

The PDF page's TypeScript declarations take the bridge, UI, view-state and file-sheet types from the host, so they type-check without `@jini-ai/office`: `loadPdfFile<{ bridge: PdfBridge; ui: DocumentsUi; viewState: PdfViewState; fileSheet: ViewerFileSheet<ReactNode> }>()`.
