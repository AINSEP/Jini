# @jini-ai/file-processor

Give an agent the same file-reading tool across runtimes. The Node entry reads UTF-8 text,
CSV and image metadata. It does not require CMS or any document parser peer. It does not return
image bytes to the model. Keep image delivery on the host's existing image prompt path.

```ts
import { buildFileReadTool, createFileReader } from '@jini-ai/file-processor';
import { createGuardedFileReader, createNodeGuardedReaderFilesystem } from '@jini-ai/platform/fs';

const filesystem = createNodeGuardedReaderFilesystem({});
const reader = createFileReader({ roots: { project: projectDirectory } }, {
  openGuardedRoot: (request, options) => createGuardedFileReader({ ...request, filesystem }, options),
});
registry.register(buildFileReadTool({
  reader,
  policy: readPolicy,
  attachmentsForRun: async ({ run, principal }) => {
    const conversation = await findAuthorizedConversation({ runId: run.id, principal });
    if (!conversation) return undefined;
    return {
      resolveAttachment: ({ id, maxBytes }, options) =>
        conversation.readAttachment({ id, maxBytes }, options),
    };
  },
}));
```

The host must check the authenticated principal and exact run when binding the conversation.
`readAttachment` returns `{ bytes, name, mime? }` or `undefined` for an absent or foreign ID
and should enforce the supplied byte cap before loading the attachment. The tool never
accepts a conversation selector. Non-tool callers can pass the bound port directly to
`reader.read({ attachmentId }, { attachments })`.

For paths, pass `{ root, path }` with a named root and relative path. The reader uses the
host-supplied platform guard for containment, sensitive names, descriptor reads and size checks.
An attachment-only host does not need a filesystem adapter.
Only grant roots intended for agent reads. Host deny rules can add to the defaults.
Refusals use `outside_root`, `unknown_attachment`, `too_large`, `unsupported_type` or `denied`
and never include raw parser errors or host paths.

Text, CSV and PDF responses can carry a `nextCursor`. Pass it back as `cursor` with the same
source. Excel includes the sheet count and a header with bounded rows per returned sheet. To continue a sheet, pass its
zero-based `sheet` index and that sheet's `nextCursor`. Start from the beginning if the file
changed. Binary type comes from byte sniffing. For UTF-8, matching delimited records can
identify a CSV without a hint. A CSV name or MIME hint covers ambiguous one-column files.
CSV detection samples the first non-empty records, ignores separators inside quoted fields,
and falls back to comma. Set `delimiter` to `','`, `';'`, `'\t'` or `'|'` on `reader.read` or
`read_file` to override detection. Pass the same delimiter when continuing with `nextCursor`.
Malformed quoted fields report the record's starting line and the delimiter used.
Text and table values are secret-redacted before tool output.

## Workspace image and PDF preview

Register `buildFileViewTool` from `@jini-ai/file-processor/read/pdf-raster` with
your read-tool policy and `readAuthorizedFile` resolver. The resolver looks up
an opaque file ID in the app workspace for the authenticated run and principal.
It must enforce the supplied byte cap before loading bytes and return
`undefined` for an absent or inaccessible ID.

`view_file` returns one inline PNG, JPEG, GIF, or WebP image, or a JPEG of one
PDF page. Pass `page` for a specific PDF page, starting at 1. The tool enforces
a 16 MiB input limit and a 1 MiB encoded result limit.

## Host CSV imports

Use a dedicated `createFileReader` with `cellMode: 'raw'` to preserve the contents of CSV
fields. Configure `csv: { blankRecords: 'keep' }` to preserve physical blank records as
`['']`, or use `'skip'` to skip them. Both settings preserve quoted empty fields and
ragged rows. A record separator at end of file does not add another record.

The first record is returned as `header`. Read `rows` and follow `nextCursor` until the
import is complete, or reject a paged result when the host requires the import to fit one
page. Set `maxInputBytes`, `maxRows`, `maxColumns`, and `maxOutputBytes` in the reader
limits. The CSV options also support `maxRecordBytes` for the encoded record and
`maxCellChars` for each decoded field. Use the default redacted reader for agent tools.

## Host CSV imports

Use a dedicated `createFileReader` with `cellMode: 'raw'` to preserve the contents of CSV
fields. Configure `csv: { blankRecords: 'keep' }` to preserve physical blank records as
`['']`, or use `'skip'` to skip them. Both settings preserve quoted empty fields and
ragged rows. A record separator at end of file does not add another record.

The first record is returned as `header`. Read `rows` and follow `nextCursor` until the
import is complete, or reject a paged result when the host requires the import to fit one
page. Set `maxInputBytes`, `maxRows`, `maxColumns`, and `maxOutputBytes` in the reader
limits. The CSV options also support `maxRecordBytes` for the encoded record and
`maxCellChars` for each decoded field. Use the default redacted reader for agent tools.

## Opt-in document formats

To enable a format, **add its parser to your app's own `package.json` and import the matching
subpath**. Installing the package for `@jini-ai/file-processor/captions` installs no
document engines or bundled fonts. ZIP inspection uses the included `yauzl` dependency.

```ts
import { parseCaptions } from '@jini-ai/file-processor/captions';
```

Calling a document adapter that needs a missing optional peer rejects with
`code: 'MISSING_OPTIONAL_PEER:<package>'` and a message naming the package to install.
Install the peers for the specific operation you use.

| Import from `@jini-ai/file-processor` | Install in your app | What it does |
| --- | --- | --- |
| `/read/pdf` | `npm install unpdf` | `pdfExtractor` reads selected PDF pages with optional text boxes and scan detection |
| `/read/docx` | `npm install mammoth` for standard DOCX text or HTML, `npm install word-extractor` for legacy .doc or WordExtractor DOCX text | `docxExtractor` reads paged Word text, `readWordText` reads bounded whole .doc or .docx bodies, and `readDocxHtml` imports rich DOCX as sanitized HTML |
| `/read/xlsx` | `npm install exceljs` | `xlsxExtractor` reads named sheets, headers and paged display values, and `readXlsx` returns typed cells, formulas, and cached values |
| `/read/pptx` | nothing | `pptxExtractor` reads slide text, tables and notes, then the theme and layouts. `readPptx` returns the same as data, with positions, colors, fonts and embedded pictures |
| `/write/pdf` | `npm install pdf-lib`, plus `@pdf-lib/fontkit` for embedded text fonts and `dejavu-fonts-ttf` for the default embedded font | `pdfExporter` writes graphics and selectable Unicode text. `flattenPdf` flattens form fields, and `mergePdfs` combines selected and scaled pages in order |
| `/write/pptx` | `npm install pptxgenjs` | `pptxExporter` writes metadata, editable styled text, shapes and graphics, images with alt text, and speaker notes |
| `/write/docx` | `npm install docx` for blocks or `npm install html-to-docx` for rich HTML | `docxExporter` writes headings, paragraphs, bullet lists, tables and images from typed blocks or sanitized rich HTML |
| `/write/xlsx` | `npm install exceljs` | `xlsxExporter` writes typed cells and explicit formulas |

```ts
import { createFileReader } from '@jini-ai/file-processor';
import { pdfExtractor } from '@jini-ai/file-processor/read/pdf';

const reader = createFileReader({ roots: {} }, { extractors: [pdfExtractor] });
```

ExcelJS 4.4.0 depends on an affected Unzipper version. If you install the XLSX
peer, merge this override into your app's root `package.json` for npm:

```json
{
  "overrides": {
    "exceljs": { "unzipper": "0.12.5" }
  }
}
```

For pnpm, merge the override into the root `pnpm-workspace.yaml`:

```yaml
overrides:
  'exceljs>unzipper': 0.12.5
```

Reinstall to update the host lockfile, then rerun its production audit.
[Unzipper advisory GHSA-2756-j7rr-9464](https://github.com/advisories/GHSA-2756-j7rr-9464)

html-to-docx 2.0.0 brings in an affected domutils version through html-to-vdom. If you install that
peer, override domutils in your app.

For npm, merge this into your app's root `package.json`:

```json
{
  "overrides": {
    "htmlparser2": { "domutils": "^4.1.0" }
  }
}
```

For pnpm, merge it into the root `pnpm-workspace.yaml`:

```yaml
overrides:
  'htmlparser2>domutils': ^4.1.0
```

The override needs Node 20.19 or later, or 22.12 or later, because domutils 4 is an ES module.
Reinstall to update your lockfile. Advisories: [GHSA-42h4-gpjh-8xhf](https://github.com/advisories/GHSA-42h4-gpjh-8xhf),
[GHSA-67qx-9g9r-35qr](https://github.com/advisories/GHSA-67qx-9g9r-35qr),
[GHSA-qx47-vpjg-465w](https://github.com/advisories/GHSA-qx47-vpjg-465w),
[GHSA-f3vc-4w2g-4762](https://github.com/advisories/GHSA-f3vc-4w2g-4762),
[GHSA-5pwf-qwq7-cwxj](https://github.com/advisories/GHSA-5pwf-qwq7-cwxj),
[GHSA-pvqx-4ghw-x6gp](https://github.com/advisories/GHSA-pvqx-4ghw-x6gp).

pptxgenjs 4.0.1 declares an affected image-size version. If you install the PowerPoint peer,
override image-size in your app. pptxgenjs does not load
image-size, so the override changes no output.

For npm, merge this into your app's root `package.json`:

```json
{
  "overrides": {
    "pptxgenjs": { "image-size": "^2.0.3" }
  }
}
```

For pnpm, merge it into the root `pnpm-workspace.yaml`:

```yaml
overrides:
  'pptxgenjs>image-size': ^2.0.3
```

Reinstall to update your lockfile. Advisories: [GHSA-5p2g-fcmc-qvqq](https://github.com/advisories/GHSA-5p2g-fcmc-qvqq),
[GHSA-w3rx-r6r6-pgpr](https://github.com/advisories/GHSA-w3rx-r6r6-pgpr).

If you install the `jsdom` peer, use jsdom 27 or later. jsdom 26 brings in parse5 7, which has no fixed
release ([GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84)).

Add an app-owned `FileExtractor` the same way, for example one that performs OCR on PDFs.
Without an extractor, a recognized PDF, DOCX or XLSX returns `unsupported_type` with copy
explaining that the format is not enabled. Built-in Office extractors verify ZIP expansion
with `guardOfficeArchive` before opening the documents. The guard validates required parts, paths, duplicate names, entry counts, and expansion limits.

Use `csvExporter` from the base entry point to export scalar spreadsheet rows. It
prefixes formula-looking strings with an apostrophe in every row, including headers, and preserves typed
negative numbers as numbers. Read formulas remain data until a spreadsheet application
opens a workbook containing them.

The exporters are host APIs. There is no agent write tool. Each subpath exports its own
document type. Pass `{ document, limits: {} }` for the default budgets or override the relevant
input bytes, output bytes and item caps. Output is `{ mime, bytes }` and is never written to disk
by the exporter. Pass one-based `pages` to `pdfExtractor.extract` and set `layout: true` for normalized boxes and scan detection. Pass `{ bytes, pages, scale }` entries to `mergePdfs` when an input needs selection or scaling. Both exporters accept a document title. PDF text uses an embedded DejaVu Sans font by default, and the PDF document can supply font bytes for other glyphs.

For typed XLSX imports, `readXlsx` includes merged ranges in the sheet dimensions
and emits the master cell's value only. XLSX defaults to a 500:1 expansion ratio and
a 128 MiB absolute expanded-size cap. For more compressible files, pass both byte caps explicitly:

```ts
const archiveBudget = { maxInputBytes: 12 * 1024 ** 2, maxExpandedBytes: 48 * 1024 ** 2 };
const sheets = await readXlsx({ bytes, archiveBudget });
const exported = await xlsxExporter.write(
  { document: sheets, limits: { maxOutputBytes: 12 * 1024 ** 2 } },
  { dateFormat: 'yyyy-mm-dd', compression: 'deflate' },
);
```

The absolute XLSX policy still verifies the archive and checks its expanded byte count.
Exporter deflate is opt-in and subject to source and encoded output budgets. Use the
absolute read policy for compressed workbooks that exceed the default ratio check.
The date format changes only the spreadsheet display. The underlying serial stores the
full timestamp.

PDF sizes are points, PowerPoint positions are inches, and Word image sizes
are pixels. Supply image bytes directly as PNG or JPEG. This package does not resize images.

<!--
npm pack cannot rewrite workspace: ranges. Stage the built package with pnpm's publish
manifest first, then repack the actual publish layout with npm for the consumer smoke test.
The standalone packed smoke script was removed. This still applies to manual checks.
-->

## CMS compatibility

`fs_read_file` retains its root and permission rules, raw text response, and its existing
injected reader contract. A CMS host can bind the shared reader at composition time:

```ts
import { readGuardedText } from '@jini-ai/file-processor';

const guardedText = (request: { rootPath: string; relativePath: string }) =>
  readGuardedText(request, { guard: { denyRules, limits, openGuardedRoot } });
```

Pass that function as `guardedText` in the CMS tool dependencies. Without it, CMS calls
the existing `readFsFile` directly. This does not enable the general tool or change the
legacy listing and write tools.

## Isolated attachment reads in Node

Create one reader per authorization scope and reuse it so reads share the FIFO queue.
The host resolves each opaque string handle, checks access, enforces `maxBytes` while
opening, and returns `{ bytes, size, mime, name }` with a filename only.

```ts
import { createIsolatedFileReader } from '@jini-ai/file-processor/isolated';

const reader = createIsolatedFileReader({
  openApprovedBytes: (handle, { maxBytes }) => bridge.openApprovedBytes(handle, { maxBytes }),
  maxConcurrent: 2,
  timeoutMs: 30_000,
  maxOldSpaceMb: 256,
});
const { text, truncated, kind } = await reader.read({ handle }, { signal });
```

The example shows the defaults. The timeout starts on admission and covers opening
and extraction. Aborting a queued request skips opening entirely. A late host result
is discarded. Use `read` for isolated extraction. The standard `AttachmentReader`
method `resolveAttachment({ id, maxBytes }, { signal })` only resolves approved bytes.

Each read forks a fresh worker. Only bytes, filename and MIME hint cross IPC.
The worker uses the existing attachment reader with empty roots and loads the
optional parser for the detected format. Install the corresponding peers above.
`kind` matches the reader's content kind. Pages and sheets are separated by blank
lines, table cells by tabs. Images have empty text. `truncated` indicates more
pages, rows, sheets or lines are available.

Catch `IsolatedFileReaderError` for `TIMEOUT`, `ABORTED`, `CRASHED` or `OOM`.
Timeout and abort kill a running child. OOM requires a V8 memory diagnostic.
An unexplained exit, including an external kill, reports CRASHED. Reader refusals
retain `FileProcessingError` codes. Host opening errors propagate to the caller.

A custom `spawn(workerUrl, forkOptions)` can adapt Node's `fork` to a desktop host.
Preserve advanced IPC serialization and the heap flag, and ship the compiled
worker alongside the entry point. The limit applies to V8 old space only.
Process isolation contains parser crashes but provides no OS permissions sandbox.

### Document editors and browser export

- Use `readWordText({ bytes, format: 'docx', docxText: 'word-extractor' })`
  for WordExtractor whole-body and paragraph spacing. Both DOCX text modes
  run in a worker with a 12-second deadline and a 512 MiB old-generation heap limit.
  Use `maxCharacters` for a separate UTF-16 body limit.
- Use `preflightDocxArchive({ bytes, maxEntries, maxExpandedBytes })` to inspect
  declared sizes before decompression. Full readers also verify payload sizes.
- `readDocxHtml` takes an optional `html` object for run-style, node, sibling,
  table-cell, and UTF-16 character budgets. Set `rasterValidation: 'declared-type'`
  to delegate PNG, JPEG, GIF, and WebP decoding to the editor.
- For rich output, pass `{ html, title, page }` to `/write/docx` or
  `/write/pdf/html`. Page options take paper size, orientation, margins in points,
  and optional header and footer HTML. The exporters also read `data-page-size`,
  `data-orientation`, `data-page-margin`, `data-page-region`, and `data-page-break`
  markers from the fragment. PDFs repeat the regions as selectable text. Install
  the optional `html-to-pdfmake`, `jsdom`, and `pdfmake` peers for the rich PDF subpath.
- In a browser, use `/write/pdf/browser` for positioned graphics and inline image
  bytes. Install `pdf-lib` and add `@pdf-lib/fontkit` if supplying custom font bytes. Its default font is Helvetica. Use `/write/pptx` in Node or the browser
  and pass `canvas: { width, height }` in inches to set the slide size.
- To export onto an Excel workbook, pass `{ sheets, original }` to `/write/xlsx`.
  Existing cell number formats are retained unless overridden. Supply formula
  results in `value` to write their cached values. Saving rewrites the file with
  ExcelJS and preserves its supported workbook features.
