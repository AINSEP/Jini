# Changelog

## 0.7.45

- PowerPoint export of HTML slide decks now has editable text. The slide picture is taken with that text hidden and native text boxes are placed over it; charts, drawings and special text effects stay in the picture. `deck.export` reports `editableSlides` and `pictureSlides`. Hosts with their own `SlideCapture` can add the optional `separateText` method; without it the export is unchanged. `@jini-ai/office/slides/pptx` now also needs the optional peer `jszip`.

- Import Markdown and plain text files into Docs as well as Word files.

- Slide HTML keeps `<u>`, `<s>`, `<ins>` and `<del>`. They were removed together with their text.

- Keep what the user types after a single click on a spreadsheet cell.

- Accept and read UTF-16 text files that start with a byte order mark, such as tab-separated CSV exports from spreadsheet apps and ad platforms. `detectUnicodeEncoding` in `@jini-ai/core/text` names the encoding.

## 0.7.44

- Slide charts accept numbers such as $1,234, 1,234.5 and 12% (12% plots as 12), and a bad cell is named by row, column and text. New approval-gated `deck.delete` with a revision check. UI-only tools now carry `metadata.callerScope: 'authenticated-frontend'`.

## 0.7.43

- Add injected, workspace-scoped SQLite storage for Slides and revision-checked deck deletion with optional host approval in the editor.
- Apply the shared reload guard to the lazy slide export adapter.
