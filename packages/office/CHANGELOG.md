# Changelog

## 0.7.71

- Settings routes: HTTP Kit and CMS now share one resume rule, error table, stream header set and protected-namespace check from `@jini-ai/core/settings`. HTTP Kit's live stream accepts `afterRevision`, sends `settings-resume`, treats an empty `Last-Event-ID` as no position, survives a brief poll failure, and takes an optional `writeFence`. CMS settings routes answer 503 while settings cannot start, and fixed sentences instead of an error's own text. Chat stores: every chat store now prepares messages the same way, through `@jini-ai/core/chat-storage`. The legacy SQLite store gains `createMessageEventAppender` for streamed replies, and the daemon's JSON and SQL conversation stores take the same preparation options as the chat stores. Stored schemas are unchanged and old rows still read. Markdown: chat and UI share one link rule from `@jini-ai/core/text` (UI still accepts `./` and `../`), and saved-memory previews open links in a new tab and keep table cells with backticked pipes whole. PDF and Word text: CMS and the file processor use the same PDF.js options and missing-package check. CMS reads Word files in the same worker, with the same size, time and memory limits, as the file processor. An app that bundles CMS must ship the `mammoth-text-worker.js` file beside the adapter. Spreadsheets: saving and exporting an XLSX file run the same checks as opening it. Validation rules over very large ranges are kept as ranges instead of being expanded cell by cell. Images: slide pictures, generated images and theme pictures take their type from the shared signature check, so GIF, WebP and AVIF are no longer labelled JPEG or PNG. Widgets: admin and CMS share the media editor rules from `@jini-ai/core/media-content-rules`. Agent harness: effort checks, model details and OpenCode setup share one cached model catalog. A run still continues when the catalog cannot be loaded.

- Close four gaps in saving spreadsheets.

  - Saving a CSV or XLSX copy refuses what reading it back would refuse: rows, columns, cells and cell or formula text past the configured limits.
  - Merges, sizes and hidden rows or columns changed in the grid are saved when the file's styles were too large for the grid.
  - Worksheet tab colors keep a theme or indexed color, and accept every CSS color the grid can hold.
  - An edit keeps the saved result of every formula it does not reach. Before, a function or name the calculation engine does not know turned to `#NAME?` after any edit.

## 0.7.70

- Register permanent deletion of a trashed document and its history with host approval and revision checks.

- Calculate missing CSV formula values when possible and warn about cells still missing a result in both download and Library replies.

- Quote semicolons, pipes and tabs in CSV fields so reopening a single-column export preserves the complete value.

- Allow hosts to permanently delete a trashed revision and its history after explicit confirmation.

- Allow spreadsheet hosts to observe calculation failures during CSV export and use the shared error formatter for rejected page paths.

- Include the draft or scan name in accessible button labels and distinguish repeated rows by position.

- Let hosts collect and replay document, deck and spreadsheet edits with `withOfficeUndo`. Authorized native spreadsheet captures can explicitly change protection rules while retaining protected content checks.

- Size columns from imported values when opening a spreadsheet without layout data. Cap inferred widths at 400 pixels and preserve saved column settings.

- Isolate optional measurements from delivery, document usage filters and preserve spreadsheet values when recalculation fails.

## 0.7.68

- `deck.get` without a `slideId` no longer returns a `style` key with an undefined value for a deck that has no shared style, so the result is valid JSON output.

- Absolutely positioned boxes on HTML slides can be moved and resized. Opt in by installing `interactjs` and passing `interactBoxGestures` from `@jini-ai/office/slides/interact` as `boxGestures` to `SlidesPage` or `DeckEditor`. Without the prop nothing changes. `deck.preview` takes an optional `boxes` flag, used together with `editable`.

## 0.7.65

- Update the workspace Electron runtime to 45.8.2 and require that version or a compatible newer version for the optional desktop adapters.

- `linkedom`, `marked`, `sanitize-html` and `turndown` are now optional peers, so sheets-only and slides-only apps no longer install them. Apps that use `./docs`, `./docs/docx` or `./docs/print` must add all four (`./docs/docx` also needs `jszip`, as before).

- Changing a slide's Layout no longer loses what the other layout held: switching back restores it for as long as the editor is open. Undo now works before Save, taking back unsaved changes one place at a time. `DeckEditorApi` gains `changeLayout`, for hosts that draw their own layout control.

- Type directly on a slide in the Slides editor. Click a title or body text on a structured layout or a designed HTML slide, type, then save or discard as before. Beyond what any save already normalizes, only the typed words change in the slide's source; headers, footers, tokens and images stay read-only, and typed text that looks like a token or Library reference stays as text. In browsers that cannot take typing inside the preview frame (WebKit), an input opens over the clicked text. `deck.preview` takes an optional `editable` flag, and `SlideDocuments` receives it as an optional fourth argument. Upgrade the server and the Slides UI together: an older server rejects the flag. A host that wraps the function returned by `createSlideDocuments` must forward the fourth argument, or HTML slides stay read-only. The editable frame is sandboxed with `allow-same-origin` only and never runs scripts.

## 0.7.64

- CSV plain numbers now open as number cells, so the sheet editor no longer marks them as numbers stored as text. A value stays text when writing it back would change it, when it is an integer outside the safe range, or when it has more than 15 significant digits. CSV export no longer prefixes a plain negative number with an apostrophe.

## 0.7.63

- Add optional host hooks. Without them the markup is unchanged.

  - `ResourceMonitorDialog`: `total`, `notes`, `title` (also the accessible name) and `dataAttributes`.
  - `FileTile` and `FolderTile`: `title` and `dataAttributes`; `FileTile` also takes a decorative `previewSrc`.
  - `ToolItem.dialog`: a dialog drawn beside the toolbar, so it and its typed text survive the tool moving in or out of "More tools".

## 0.7.62

- `doc.replace_section` accepts `removeTables: true` to delete the tables the new Markdown leaves out. Without it, omitted tables are still kept.

- Fix three PDF behaviours:

  - The owner's own and unassigned "Date signed" boxes can be filled again on a draft with another signer. Only a box assigned or labelled to a different signer is refused. Without a saved signature, the draft's selected signer is the owner.
  - `pdf.find_text` can reach every blank: `lineOffset` now counts across all searched pages, and `nextLineOffset` is returned whenever blanks remain.
  - Repeating Finish with the same revision returns the signed draft instead of reporting that the draft changed.

- Sticky text typed without pressing the tick is saved when the editor unmounts or the page is left. Discarded and conflicting drafts stay unsaved.

## 0.7.59

- Add a shared file tab row, host-backed file import actions, and assistant tools for reading and opening tabs in a connected workspace view.

- Let owners explicitly identify one unassigned signing-date field when finalizing a PDF. Review the claimed field and supplied date on the signing approval card.

- Fill a lone signer's signing date when finalizing a PDF even if they have no saved signature. Skip the chat prompt for dates that signing will fill automatically.

- Let PDF hosts set a deadline for the reusable signature prompt with `signaturePromptTimeoutMs`. By default the prompt waits until the user responds or cancels.

- Page through PDF signing suggestions and through blank IDs on a dense page. The Office viewer follows suggestion pages, and painted rule and checkbox processing yields on dense PDFs.

- Keep loading and focusing documents silent, and save the final paragraph only when it is part of the document. The caret remains available below the final block so editing can continue there.

- Preserve original worksheet styling and protection when renamed or reordered tabs are exported to XLSX. Keep saved worksheet IDs unique when adding tabs, and refuse merges that would hide a cell containing an empty string. Set `allowBrokenReferences` on workbook adapters to allow row and column deletion with `#REF!` in surviving formulas. Pass `{ inPlace: true }` to `patchWorkbook` to edit caller-owned content directly. Row and column deletion preserves external workbook references and shrinks ranges with both endpoints qualified by the same worksheet. Exported XLSX defined ranges follow saved row and column deletions.

## 0.7.58

- Document commands for what a person can do in the editor. `doc.format` styles a single phrase and adds strikethrough, superscript, subscript, code, links, clearing formatting, heading level, title style, indent and columns; the office plugin's `doc_format` now offers size, color, highlight and spacing too. New commands set the page, header and footer (`doc_page`), insert comments, footnotes, a table of contents and breaks (`doc_insert_element`), edit table rows, columns and merged cells (`doc_edit_table`), move sections (`doc_move_section`), and remove any of these after approval (`doc_remove_element`).

- The assistant can now see document formatting: `doc.read` accepts `formatting: true`. Replacing a section or selection keeps pictures, fonts, sizes, colors, highlight, underline and alignment the new content does not set, lists what it could not keep in `formattingLost`, and accepts `keepFormatting: false`.

- A new look for the Docs, Sheets and Slides editors: a menu row, a one-row toolbar with "More tools", and pages that follow the host's `--jini-*` tokens. Docs gains free TipTap add-ons and Sheets gains free Univer presets, each an optional peer dependency. Hosts wire their own file actions; see the package README.

- Add host-set PDF limits, off by default: `imageLimits.bytes` for signature images, `maxFields` per signing document and `maxFindTextChars` for `pdf.find_text`. A cut search result now says how many characters were left out. `imageLimits.width` and `height` are now optional.

- Spreadsheet text cells no longer show a leading apostrophe in the formula bar and cell editor. Text that pressing Enter would turn into a formula, number or boolean still keeps it.

- Add `convertSavedGrid` to `@jini-ai/office/spreadsheets`, which turns spreadsheet grids saved by a host's earlier adapter into Jini grids.

- Spreadsheet commands for what a person can do in the editor: cell borders, text rotation, custom number formats and decimal places, copy, move and drag-fill, sorting by several columns, choosing filter values, duplicating, hiding, showing and coloring tabs, reading formatting back, and charts with several series, more chart types, edit and removal. XLSX export keeps borders, rotation, tab color, hidden tabs and charts. Moving, filling and borders run on the grid engine, so the host needs the `@univerjs` spreadsheet packages installed for those three. The office agent plugin now offers the spreadsheet editing commands (`sheet_read_range`, `sheet_format` and others) once the host binds them with `bindSpreadsheetTools`.

- Slide commands to copy a whole deck (`deck.duplicate`) and to find (`deck.find`) and replace (`deck.replace_text`) text across every slide, in one undoable edit that never changes HTML tags or styles.

- Label the new deck button and show the outlined presentation drop area before dragging a file.

## 0.7.52

- The optional peers accept more versions, so a host no longer gets an install warning for them: `parse5` is now `^8.0.0` (was exactly `8.1.1`) and `electron` also allows 44 and 45.

## 0.7.51

- The document editor now sends every text it shows through `translate`, including the link, find, page setup, footnote, comment and slash menu texts, the word count and the page break label. The loading text of a library image shows the image name. Some keys carry `{names}`, such as `{count} words` and `Heading {level}`. The editor fills any that `translate` leaves in its result.

- The document editor shows an image upload failure in its own words only for typed errors; any other failure reads "Could not read the image."

- Insert a granted image at the end of a document or after a section, with alternate text and undo. The command and toolbar use the same file signature checks and 10 MiB image limit.

- Document the `domutils` override an app needs with linkedom, for GHSA-42h4-gpjh-8xhf and related advisories.

- Import presentations as editable slides through a host reader and picture storage. The page can import multiple presentations and reports omitted charts, drawings and pictures.

- A Word header or footer with several lines stays in its region on import, and its lines stay separate in the editor, the page setup form and in Word and PDF exports.

- Document the `image-size` override an app needs with pptxgenjs, for GHSA-5p2g-fcmc-qvqq and GHSA-w3rx-r6r6-pgpr.

- Save supported spreadsheet structure and formatting changes as small revision-checked patches. Grid captures remain available for changes that the incremental patch cannot express.

- Saving note details now keeps tags and links added elsewhere while they were being edited, and does not bring back ones removed elsewhere.

- The message shown after saving note details is translated.

- Importing a presentation now reports how many hidden slides it imported as visible slides.

- Importing presentations now says why each file could not be opened, including when the file is not a PowerPoint file.

- Keep the open menus of the document toolbar and the deck export menu inside the visible area. A menu beside a side panel, or inside any box that cuts off what reaches past its sides, is no longer cut off.

- If a note is deleted elsewhere while its tags or links are being edited, the form and the typed text now stay on screen, with the reason shown above.

- Retyping a note tag with other capitals no longer brings it back after it was removed elsewhere.

- The notes page now says when the list was cut, and an empty library hints at writing the first note. The document editor takes a `maxImageBytes` option (on `WordProcessor` and `mountEditor`) for images added from a file or a link. The default stays 10 MB. The size message is now the key `The image is larger than {size} MB. Choose a smaller one.`

- `createNotes` takes optional `limits`: `title`, `body` (also checked on append), `tags`, `tagLength`, `links` and `results` (list, search and backlinks; a cut search result says `truncated: true`). A refused write names the limit and the actual number. There is no limit by default.

- PDF signing batches can now fill another signer's ordinary dates, such as a date of birth. Only another signer's signing-date box is still refused, and "Date of signing" and "Date of signature" now count as signing dates. Without a saved signature, a draft that names exactly one signer accepts a date given for them; nothing is dated automatically in that case. The viewer's signing edit command is now marked as a bulk, human-signature step, signing images over 4096 pixels on either side are refused, and the `pdf.find_text` and `pdf.export` descriptions match what the commands do. `StaleInverseError`, `pdfMime`, `pdfDraftSource` and `pdfSignedSource` are exported from `@jini-ai/office/pdf/signing`, and the `PdfPageReader` type from `@jini-ai/office/pdf/tools`.

- Spreadsheets: new `sheet.delete_rows` and `sheet.delete_columns` edits and tools. Formulas, charts, merged cells and frozen panes follow the deletion, a chart left without its data is removed, and an agent asks for approval first.

- A spreadsheet can be saved after rows or columns change in a renamed or new tab, or after deleting cells that a formula depended on. Charts now stay with a tab that is renamed in the grid. The delete command still refuses to remove everything a formula refers to.

- A tab renamed in the spreadsheet grid now takes a name the workbook accepts: outer spaces are dropped, names are cut at 31 characters, and `\ / * ? : [ ]` become spaces. A number is added when that name is already used.

- The PDF field settings, deck rename and deck style panels take focus when they open, close on Escape and return focus to the button that opened them.

- The Slides page's Import button and file drop now work with the controls `createDocumentsUi` supplies: they run the import, show what happened and say why a file failed. Hosts that override `useLibraryAction` or `useFileDrop` keep their own.

- `@jini-ai/office/slides` now exports `OfficeError` and `OfficeErrorCode`, and a stray comma is gone from the `deck.set_style` description.

- PowerPoint import now says that a file is not a PowerPoint file or is damaged, instead of naming ZIP parts, and counts the tables that became plain paragraphs.

- Slide HTML now keeps table footers (`tfoot`), `abbr` and `kbd`, and the text of links drawn inside SVG. The SVG link element and its address are still removed.

- When a deck tool changes a slide's layout, the host's `SlideAssets.authorize` is now asked about every Library reference in the new layout, including one the slide already had.

- Hosts can now limit slides. `createDeckStore` and `openSlideDecks` take `maxSlides`, `createSlideRenderer` takes `maxExportBytes`, and `pointsFrom` takes `{ maxRows }`. Each error names the limit and the actual number. There is no limit unless a host sets one.

- The default Slides `composeForAssistant` no longer does nothing. When a host connects no assistant, the markup dialog now says that the markup was saved but not sent.

- Opening Rename in the slide editor now closes the Style guide panel, and the other way round.

- A host can leave out the `deck.delete` tool: pass `deckDelete: false` to `registerSlidesTools` or `registerDeckCommands`. It is still registered by default.

- With a deck panel open, the slide editor now lays itself out for the room left beside the panel, so the slide is no longer squeezed. Fields in the deck panels are styled again.

- A workbook with too many cell styles to show in the editor still opens without them, and the spreadsheet page now says so, including which changes an exported file will not carry.

- The title bar of a pinned sticky window is now a drag region, so a frameless desktop window can be moved by it. Its buttons stay clickable.

- `@jini-ai/office/stickies/react` can now be imported before a DOM exists. `mountStickies` loads `react-dom/client` on its first call, so the board or pinned window appears one tick after the call. The returned unmount function works as before.

- The sticky board and pinned window take an optional `maxTextLength` on their `ui`, which limits what can be typed or pasted into a sticky. There is no limit by default.

- Sticky text now follows the shared `--jini-text` theme token when a host sets no `--jini-foreground`. The sticky board takes optional `buttonClassNames: { create, handle }` on its `ui`, added to the "New sticky" button and the drag handle.

- `createStickies` takes an optional `taskLimits: { text, links }` for turning a sticky into a to-do. `text` shortens the to-do notes. `links` caps the links on the note: a note already at the limit keeps the links it has and the to-do link is left off. There is no limit by default.

- A table inside another table's caption no longer makes the download fail. Its content is kept, ahead of the outer table.

- A PDF signing box placed on a printed blank now keeps the words printed beside it, so another signer's "Date signed" box cannot be filled by a later value because it was given a different label.

- Choose a signing date from the calendar, keep field settings drafts while switching fields, and draw smoother signatures. Retry a failed PDF list, see simpler error messages with diagnostics, and let the host set whole-file and page-count size limits.

- Assign slugs to new SQLite decks, retain previously saved addresses after a rename, and allow a host to handle deck deletion through its trash port.

- Move deck title and style editing beside the slide canvas. Show file drop targets only while dragging, add deck list retry, give the new-deck icon a tooltip and accessible name, and default exports to a configurable 64 MiB limit.

- Preserve XLSX merges, cell styles, row and column sizes, and hidden rows and columns through workbook import and export. Imports over the spreadsheet grid budget fall back to layout without cell styles. When using an original file, conditional formatting and data validation stay at their original ranges.

- When `mountStickies` cannot start React, it now shows the failure's own text in the root instead of leaving it blank, and passes the failure to the new optional `onError` callback.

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
