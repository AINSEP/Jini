# Agent plugins source map

## Bundled office and spreadsheet modules

The PDF page loads its browser bundle from `office/pdf/ui/pdf.bundle.mjs`.
The host supplies the classified `react-dom` peer alongside React so the bundle
uses the host runtime. The package keeps the PDF page module, declarations, and
assets while excluding the build sources under `office/pdf/src`.

The spreadsheet stdio server and its workers load the bundles under
`spreadsheets/runtime`. The public analysis and SQLite APIs use bundles and
declarations under `dist/spreadsheets`. The unbundled `spreadsheets/lib` sources
remain build inputs. Release change detection includes these sources and the
PDF sources because edits to them can change the published bundles.
