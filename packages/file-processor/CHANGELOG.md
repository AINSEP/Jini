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
