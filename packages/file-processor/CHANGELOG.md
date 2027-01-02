## 0.7.71

- Settings routes: HTTP Kit and CMS now share one resume rule, error table, stream header set and protected-namespace check from `@jini-ai/core/settings`. HTTP Kit's live stream accepts `afterRevision`, sends `settings-resume`, treats an empty `Last-Event-ID` as no position, survives a brief poll failure, and takes an optional `writeFence`. CMS settings routes answer 503 while settings cannot start, and fixed sentences instead of an error's own text. Chat stores: every chat store now prepares messages the same way, through `@jini-ai/core/chat-storage`. The legacy SQLite store gains `createMessageEventAppender` for streamed replies, and the daemon's JSON and SQL conversation stores take the same preparation options as the chat stores. Stored schemas are unchanged and old rows still read. Markdown: chat and UI share one link rule from `@jini-ai/core/text` (UI still accepts `./` and `../`), and saved-memory previews open links in a new tab and keep table cells with backticked pipes whole. PDF and Word text: CMS and the file processor use the same PDF.js options and missing-package check. CMS reads Word files in the same worker, with the same size, time and memory limits, as the file processor. An app that bundles CMS must ship the `mammoth-text-worker.js` file beside the adapter. Spreadsheets: saving and exporting an XLSX file run the same checks as opening it. Validation rules over very large ranges are kept as ranges instead of being expanded cell by cell. Images: slide pictures, generated images and theme pictures take their type from the shared signature check, so GIF, WebP and AVIF are no longer labelled JPEG or PNG. Widgets: admin and CMS share the media editor rules from `@jini-ai/core/media-content-rules`. Agent harness: effort checks, model details and OpenCode setup share one cached model catalog. A run still continues when the catalog cannot be loaded.

## 0.7.70

- Quote semicolons, pipes and tabs in CSV fields so reopening a single-column export preserves the complete value.

- Set `maxBytes` on lossless image scrubbing and inspection. Catch `MalformedExifError` for unreadable EXIF while retaining the existing invalid-image code.

- Preserve speaker note line breaks, blank paragraphs and indentation when importing PowerPoint presentations.

- Keep native Word equations as editable LaTeX text in document imports, text extraction and media previews. Mark approximate conversions explicitly.

## 0.7.65

- AVIF attachments: pass `convertImage: convertImageForModels` (from `@jini-ai/file-processor/metadata/image`, needs `sharp`) to the attachment routes to store AVIF pictures as JPEG or PNG, which the assistant can open. A picture that cannot be converted is refused with a message asking for a JPEG or PNG. Without a converter the file is stored as before and the assistant is told to ask the person for a JPEG or PNG.

## 0.7.62

- Lossless image metadata stripping:

  - `allowedExifTags` also takes a list per EXIF directory (`{ image, exif, gps, interop }`), so keeping Interoperability ids no longer keeps the same numbers in the GPS directory. A plain list behaves as before.
  - A file with more than one EXIF block is cleaned even when a block cannot be read; the unreadable block is removed whole.
  - The size limit is 256 MiB (was 32 MiB), and the decode check accepts up to 268 million pixels (was 32 million).

## 0.7.58

- Lossless image metadata scrubbing now trims bytes after the end of the picture and drops later EXIF blocks instead of refusing the file. New `CAPTURE_EXIF_TAGS` is an opt-in list that keeps capture time, camera, lens and exposure fields, and new `findImageMetadataLeftovers` reports what a file still carries.

## 0.7.52

- Exporting rich HTML no longer fails or garbles fonts whose name has a space. PDF export with Courier New or Times New Roman used to fail, as did an unquoted unknown name such as `Nonexistent Sans 3`, and now draws the matching font or the default one. A font list uses its first name the PDF has. Word export wrote a quoted name as `&quot`, in the body, header and footer; it now writes the name itself.

## 0.7.51

- Document the `domutils` override an app needs with html-to-docx, for GHSA-42h4-gpjh-8xhf and related advisories.

- Import presentations as editable slides through a host reader and picture storage. The page can import multiple presentations and reports omitted charts, drawings and pictures.

- Word and PDF exports keep the text inside columns, a table of contents and other plain HTML wrappers. It was dropped before. Columns are written one after the other.

- A Word header or footer with several lines stays in its region on import, and its lines stay separate in the editor, the page setup form and in Word and PDF exports.

- Document the `image-size` override an app needs with pptxgenjs, for GHSA-5p2g-fcmc-qvqq and GHSA-w3rx-r6r6-pgpr.

- Recommend jsdom 27 or later, because earlier versions bring in parse5 7 (GHSA-wp8c-jm64-5g84).

- Checklist boxes now show in PDFs made from HTML. They are drawn with `dejavu-fonts-ttf` when it is installed, and written as `[x]` and `[ ]` when it is not.

- A PDF made from HTML no longer drops the header or footer lines that are taller than the page margin. The body starts lower or ends higher to make room. A header or footer too tall for the page is cut and says so on the page.

- Preserve XLSX merges, cell styles, row and column sizes, and hidden rows and columns through workbook import and export. Imports over the spreadsheet grid budget fall back to layout without cell styles. When using an original file, conditional formatting and data validation stay at their original ranges.

- The Word and PDF writers no longer lose the text inside elements they do not know, such as `details`, `address`, `button` or a custom element, or inside a table caption. Scripts, styles, templates and other non-content are still left out.

## 0.7.50

- PDF and Word exports keep `http`, `https` and `mailto` links, in the body and in headers and footers. Script links are still removed. Text and highlight colors written as `rgb()` or as a basic color name are kept as well.

- Lossless metadata removal now checks the order and image data of every animated PNG frame, and refuses a file where a frame cannot be read.

- Lossless metadata removal no longer lets text through in animated WebP frames, PNG colour profile names, JPEG headers, or GIF looping blocks. A JPEG header thumbnail is removed, and a header or looping block with extra bytes is refused.

- Add an image metadata removal option that preserves the compressed picture, colour profile, and EXIF orientation in JPEG, PNG, WebP, and GIF.

## 0.7.48

- PDF reading no longer fails when one process also reads PDFs with `pdfjs-dist` (as the `@jini-ai/office` PDF adapter does). When `pdfjs-dist` is installed, the readers built on unpdf use it instead of unpdf's bundled copy. It is a new optional peer dependency. Rendering a page works with either engine. A host that passes unpdf's own canvas factory to that `pdfjs-dist` should leave it out, since the newer renderer asks it for a method it does not have.

- Update HTML parsing and serialization to parse5 8.1.1.

## 0.7.47

- PDF page layout reports printed checkboxes (`source: "checkbox"`, with `height`) from box glyphs, bracket pairs and small outlined squares.

- `readPptx` reports the alignment (left, center, right, justify) each paragraph sets on itself. Alignment inherited from the layout or master is not reported.

## 0.7.45

- Read PowerPoint files. `@jini-ai/file-processor/read/pptx` adds `pptxExtractor` for file readers and `readPptx`, which returns slides, notes, theme colors and fonts, layouts with placeholder positions, and embedded pictures.

- Accept and read UTF-16 text files that start with a byte order mark, such as tab-separated CSV exports from spreadsheet apps and ad platforms. `detectUnicodeEncoding` in `@jini-ai/core/text` names the encoding.

- Document the six opt-in format adapter subpaths and their individual peer install commands.
- The package installs `yauzl` for ZIP inspection. Hosts still install Mammoth or ExcelJS when opting into their document adapters.

# Changelog

## Unreleased

- Add bounded, model-independent reading of approved paths and conversation attachments.
  Text, CSV and image metadata work without document-format peer dependencies.
- Add opt-in PDF, Word and Excel extraction plus PDF, PowerPoint and Word export.
