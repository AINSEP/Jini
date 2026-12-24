# Changelog

## 0.7.50

- Show a labelled New deck button and a visible PowerPoint drop area. Hosts can choose the heading level of an embedded deck editor.

- Deck tools can now check Library references: give `SlideAssets` an `authorize(reference, kind, caller)` method and it is asked before `deck.create`, `deck.add_slide`, `deck.update_slide` or `deck.set_style` puts a new image or spreadsheet into a deck for a caller other than the person. The check must be synchronous. `SlideAssets.chart` also receives the caller.

- `deck.chart` and `deck.preview` are now marked for the screen only, like `deck.image`, and calls to all three by the assistant are refused. Hosts must report the person as the caller for calls made by the Slides page.

- A deck now keeps the 20 latest earlier versions for undo instead of every version, so its stored row stops growing with each edit.

- Inserting a document image from a web address is now limited to 10 MB. A host can provide `imageSource.readLink(url)` to read the address itself and decide which ones are allowed. The form's labels and status messages go through the editor's `translate`.

- Saving or exporting a document no longer saves unsaved editor text when the host's `ownsDraft` says it is not the caller's. A host that does not provide `ownsDraft` behaves as before.

- After saving note tags and links, the fields follow the note again, so a tag added by someone else is no longer dropped by the next save.

- Signing or finishing a PDF now also dates the owner's empty "Date signed" boxes that were already on the page. Another signer's date box and other dates, such as a date of birth, stay empty. A date box added at a printed blank without a label now takes the printed words beside it as its label.

- The approval card for `pdf.finish_signing` now lists each filled field with its page and value.

- `pdf.import` with a path now asks for approval when the assistant calls it, and refuses the import if the file changed while the approval was open. Imports that the person starts run without a card, as before.

- The quick note details form keeps tags and links that are being typed when the note's own text saves, and pressing Save again while a save is running does nothing.

- Writing a value into a cell hidden under a merged range is now refused with the range named, instead of failing later at export. Appended rows land below a merge that reaches past the last filled row.

## 0.7.49

- Allow PDF approval callbacks to distinguish expired requests from explicit declines.

## 0.7.48

- Highlight Present as the main toolbar action and use the page background around the slide preview.

- Check that a signing result still points to the PDF copy published by the request.

- Update HTML parsing and serialization to parse5 8.1.1.

- `@jini-ai/office/pdf/signing` adds `createAsyncPdfSigning`, for hosts whose database is asynchronous. It works over a store port scoped by workspace, keeps each person's saved signature private, and publishes each signed copy once even when a request is retried. `createPdfSigningPort` accepts either service. The SQLite signing store is unchanged. The PDF commands in `@jini-ai/office/pdf/tools` accept either signing service, a `PdfToolLibrary` whose reads may be asynchronous, and an access check that may return a promise, which they await. Register one set of commands for each signing scope. A check that returns a promise is now refused by the SQLite signing service and library at the points inside a write where they cannot wait for it. Command handlers and approval text that were synchronous now return promises. A host that runs commands through `runPdfCommand` or `bindPdfToolCommands` needs no change; one that calls a definition directly must await it.

- The PDFs list has one way to add a file, the drop area: the description line and the "+" button that repeated it are gone, along with the `.jini-office-pdfs-pick` rule.

- Stylesheets no longer read CSS variables that nothing defines.

  - `@jini-ai/ui` `variables.css`: material roles (panel, overlay, control, border width) now have values without a theme loaded.
  - `@jini-ai/office`: sizes, fills, weights and selected/danger states in the PDF, Docs, Notes and Stickies stylesheets have fallbacks. The slide dialog scrim uses `--jini-overlay-bg` (it used the blur filter as a background, so there was no scrim).
  - `@jini-ai/admin` `themes/default/admin.css`: defines the `--jini-admin-*` names its screens and shell read, at zero specificity, so a host's own values still win.

## 0.7.47

- The document editors fit a narrow window: under 560px the less used buttons move into "More tools", and menus and the slash menu stay inside the window.

- Docs checklists keep their ticks when imported from or exported to Markdown, and Word and PDF exports show them as boxes.

- The Docs editor mounted without its own icons draws toolbar icons instead of printing their names as words.

- `doc.format` also takes font size, text color, highlight and line spacing. A value that documents do not allow is refused instead of being dropped.

- Office list pages: the PDF list keeps space around its search box and leaves out the page count when it is unknown, and the Docs and Spreadsheets lists draw the search icon inside the search box with matching name fields.

- The Notes texts come in 21 languages, exported as `notesI18n` by locale code and as one object each. The 20 besides Spanish are machine translations that native speakers have not reviewed.

- Leaving a changed note no longer loses the typing. Going back, opening another note or closing the editor saves it, and a new note is created only if something was typed. If the save fails, the Notes page says why and keeps the draft so it can be reopened, also after you have left Notes and come back. A note reopened at once is read after that save. The Notes UI takes the optional `onLeaveSave` and `guardClose` ports.

- Office hosts can leave out features they do not have. `StickyBoardUi.tasksAvailable: false` hides the To-do conversion, and `createStickies` no longer requires `createTask` (converting then fails with `missing-capability`). `DocumentsUi.signingAvailable: false` shows PDFs with form filling and no signing, including no signing badges or wording in the PDF list. Both default to the previous behaviour.

- Office storage can permanently delete a row and its history, checked against the row's revision.

- Closing or reloading the tab, or closing the app window, no longer loses the last Docs, Slides or Spreadsheets edits. The Office page holds the window once and saves. If the save fails, the next close goes through. The Slides editor takes an optional `guardClose` port for this.

- Spreadsheets: `sheet.format` can now style, merge, size, hide and freeze cells, rows and columns, and a new `sheet.manage_sheet` tool renames and reorders tabs. `sheet.delete_sheet` deletes a tab and asks for approval before an agent does so. These layout changes are not written to XLSX export.

- `createElectronSlideCapture` limits each load, screenshot, print and text read to 30 seconds by default (`timeoutMs` to change it). A step that runs out of time closes the capture window and fails the export with the step and slide number.

- Sheet chart slides accept an optional `chartType` of `bar` (vertical), `line` or `pie`, with a picker in the slide inspector and matching exports. Slides without it render as before.

- The slide sanitizer keeps the text inside passive tags it does not allow, such as links, fonts and custom elements. Scripts, frames and embeds are still removed with their contents.

- The spreadsheet page offers "Load latest version" when a save is refused as stale, and lists the unsaved cell values so they can be applied again.

- The Docs editor keeps font, size and text color when saved HTML is reopened. Before, they were dropped on load and lost for good on the next save.

- Batch fill and sign dates only the owner's own Date signed boxes. Another signer's date box is left empty, and giving it a date is refused. A date placed on a blank without a label is judged by the text printed beside it, so a date of birth blank stays empty. A label in a separate text run to the left of a blank counts too, a placed blank with no printed label is left empty, and "Today's date" reads as a signing date. The result lists the date fields left empty in `emptyDateFields`.

- Flat PDFs report printed checkboxes (typed boxes and small outlined squares) as blanks with source "checkbox". Such a blank takes only a checkbox field.

- PDF text search and signature detection list at most 200 blank lines and 200 suggestions, and say how many more were left out.

- The `sheet.add_rows` tool takes optional `keyColumns`. Rows whose key values are already in the worksheet, or repeat within the batch, are skipped and listed in `skippedRows`, so sending the same batch twice adds nothing.

- `createBrowserSlideCapture` also accepts `{ browser }`, an open browser in which it closes only its own context, or `{ launch }`, a launcher for the browser it uses and closes.

- `@jini-ai/office/slides/capture` exports `slideTextScript` and `readSlideText`, so a host with its own capture can produce editable text.

- The default slide toolbar keeps Delete deck in the three-dots menu, away from Present. Slide HTML starts collapsed, and the packaged Slides list no longer repeats the page title on screen.

- The spreadsheet grid no longer puts host surface colours over its own greys in dark mode.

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
