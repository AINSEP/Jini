# Changelog

## 0.7.46

- Save unsaved Docs and Spreadsheets edits when their page closes, including a cell that is still being edited.

- The slide, header and footer HTML boxes show their markup indented, one element per line. Opening a slide does not change its saved HTML. `prettifyHtml` moved to `@jini-ai/core/text`. It now also indents SVG shapes and keeps an empty element on one line. `@jini-ai/admin/pages/lib/prettify-html` still exports it.

- The Slides presenter and pop-ups fit the window in a host page without a CSS reset, so the exit button is no longer cut off. A deck opens from the list again after leaving it through the Slides tab.

- Dragging a slide shows its thumbnail under the pointer. `SortableGroups` takes an optional `renderPreview`.

- Slides can be dragged into a new order in the packaged Slides page. Hosts using `@jini-ai/office` directly can supply the new optional `SlideSorter` port, and `useDeckEditor` has `moveSlideTo`. `SortableGroups` accepts `menu={false}` and an `overlayContainer`.

- Full screen in the slide editor fills the screen with the editor alone, not the host page, and covers the window where the browser refuses.

- The Slides editor draws its commands as icon buttons with an export menu. Hosts can rearrange it with `DeckEditor` children and the new `Deck*` parts, build their own screen with `useDeckEditor`, or start from `createDocumentsUi`. The packaged page accepts a `toolbar` option.

- The Slides editor saves an open draft when the user leaves it, instead of dropping it. Opening the deck again waits up to ten seconds for that save. If it fails or takes longer, the Office page says so, or the new `onSaveFailed` option of `mountOffice` receives the error and the deck's id and title.

- A deck opened from the file list stays open after it is renamed, adding or duplicating a slide selects the new slide, and saving no longer shows the old text for a moment. The Slides export menu stays on screen when the toolbar wraps.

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
