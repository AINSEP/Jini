---
"@jini-ai/canvas": minor
---

Add optional drawing SVG export to the sketch editor. Hosts using the bundled adapter can
enable **Export drawing SVG** by passing
`onExportSvg={async ({ bytes, mime }) => saveDownload('drawing.svg', bytes, mime)}`.
Custom engines can supply `exportToSvg` to enable the same action. The drawing editor
validates the SVG before sending it to the host save callback.
