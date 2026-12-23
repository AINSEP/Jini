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
