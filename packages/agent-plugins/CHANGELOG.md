## 0.7.70

- The calendar event list no longer returns `end: undefined` or `timeZone: undefined` for an event with no duration, so hosts that check tool results as strict JSON accept the list.

- Allow hosts to supply per-plugin bindings for read-only calendar sources through the existing contribution loader.

- Add occurrence listing, free/busy and meeting time queries to the in-memory and SQLite calendar stores. Use Temporal for daylight-saving transitions.

- Support owner deletion of saved CLI provider fields through the host credential store.

- Quote semicolons, pipes and tabs in CSV fields so reopening a single-column export preserves the complete value.

- Start Expo builds in the cloud and retry typed capacity refusals on a Mac.

- Keep repeating all-day events busy on dates when daylight saving skips the rule's clock time.

- Save pending PDF form edits through the Office close guard.

- Ship declarations for the existing Office page factories and scheduler notification modules so strict TypeScript hosts can import them.

- Bundle the calendar time zone library with the plugin and refresh the catalog of shipped files.

- Make key cards shorter and easier to use: the "Get a key" address is a real link to the page that makes the key, repeated CLI and provider rows are gone, and an empty status line no longer leaves a gap under the buttons. Card details accept `format: 'link'`, and provider keys accept `helpKind: 'docs'` when only documentation is known.

- Keep existing host implementations compatible while exposing save failures, IPC peers and calendar availability on the supplied implementations.

- Reuse verified manifest identities across individual installs while checking for new and changed revisions.

- Exclude plugins marked Soon from assistant enable offers.

- Allow a host or conversion caller to select an available H.264 encoder.

## 0.7.68

- A person can save a key for any provider OpenCode supports (the models.dev catalog, shipped as a snapshot), including providers that need several values. New `@jini-ai/core/provider-keys` for provider pickers, `opencodeProviderKeyTables` in `@jini-ai/agent-runtime/provider-env` for a fresher catalog, and a `providerKeys` option on the native runtime.

## 0.7.66

- `credential_save` takes kind `cli-provider-key` (target `<cli id>/<provider id>`) through the optional `cliProviderKey` adapter; `createCliProviderKeySaveAdapter` builds it on the secret card.

- A host can set the Gmail draft file limits (`maxAttachmentBytes`, `maxDraftFiles`, or `JINI_GMAIL_MAX_ATTACHMENT_BYTES` and `JINI_GMAIL_MAX_DRAFT_FILES`); the tool text and the check use them. An attached email with no size of its own shows the sum of its parts, or no size.

## 0.7.65

- Replacing an Agent Plugin with one from another publisher now shows who it changed from and to, at upload preview, install, update and activation. The publisher is the declared publisher id when both revisions declare one, otherwise the manifest `author`. It is a notice only: what is admitted is unchanged.

## 0.7.64

- Let an assistant navigate an open calendar, select a visible item and show or hide a source through the host page bridge. The command reports success after the calendar draws the requested change. Include the calendar command in the shipped tool inventory.

- Support host-defined calendar item kinds with names, colours, and independent visibility. The host can classify workspace items, save kind visibility, and expose those preferences to the assistant.

- A tool list with every tool switched off stays off on a host that stores it as a JSON column. It is now saved as `[""]`; rows saved as `[ ]` still read as none.

## 0.7.63

- Apply the host approval policy to plugin contribution tools: `attachPluginContributionTools` accepts `applyApproval`, `registerEnabled` passes it on, and deleting and paying tools always ask once. A scheduled paying call to such a tool shows only the payment card.

- `hostSoonPluginIds` is now optional on the Soon maturity hooks.

- Uninstalling a plugin, and previewing that, now reads only that plugin's installed revisions.

## 0.7.62

- Add `installAgentPluginBatch`, which installs many packages with one installed-identity read, and `readAgentPluginArchiveIdentity`, which returns a package's id and version without extracting it. A host can bind the new `identityAdmissionBatch` port to the plugin host's `withInstallIdentityBatch` so batched installs and bundled seeding read its identities once per batch.

- `doc.replace_section` accepts `removeTables: true` to delete the tables the new Markdown leaves out. Without it, omitted tables are still kept.

- Server log buffers take `redact`, `decode` and `maxMessageLength` and can be subscribed to; log files take `redact`; `readLogFileEntries` and `readStructuredLogRecord` are added. New: `createJsonConsoleLogger`, `createLocalIncidentReporter`, `createForwardingIncidentReporter`, `asyncRoute`, `addNullable`, `allowedOriginsFor`, `toAgentPluginToolId`, `confirmationChoiceInterrupt`, `createConfirmationDelivery`, `parseWhyCommentsDiff` and the lost-comment helpers. `extractPostPlainText` takes `maxChars` and `spacing`; `planMessageFork` takes `limits` and `buildForkSeed` a `sourceHref`. Defaults are unchanged.

## 0.7.59

- Expose host-owned calendar source visibility through read and partial-update tools.

- Allow hosts to raise the folder ZIP entry limit for exports. Both encoders still default to 4,096 entries and enforce the non-ZIP64 format limits.

- Add a shared file tab row, host-backed file import actions, and assistant tools for reading and opening tabs in a connected workspace view.

- Page through PDF signing suggestions and through blank IDs on a dense page. The Office viewer follows suggestion pages, and painted rule and checkbox processing yields on dense PDFs.

## 0.7.58

- Cap the enabled-plugin startup note at 12 KiB and point to installed-plugin search when the rest of the list is omitted.

- Let one-line event titles use the room underneath the hidden resize handle.

- Match the calendar navigation buttons to the height of Today.

- Keep a short start time visible on timed events in narrow month and week views.

- Let hosts supply translations for the calendar view picker.

- A saved Cloudflare token without an Account ID now looks up the one account it reaches.

- Results that report a freshly connected tool server now say that tools not yet listed arrive with the next message, so the assistant does not reconnect to find them.

- The email `channel_receive` tool accepts a bare UID number saved by an earlier implementation, returns the full `<uidValidity>:<uid>` checkpoint and adds a `notice` that a mailbox reset could not be checked.

- Let the host configure the email sender display name and default subject for new messages. Document how to migrate a legacy inbox checkpoint safely.

- Gmail `mail.update_draft` now edits drafts with attachments, inline images or HTML in place. Changing only the recipients or subject keeps the whole body byte for byte; new text keeps attachments and inline parts, and is refused with a specific reason only where formatting or split text would be lost.

- Include room names in automation inventory and a warning code for grants that can affect several devices.

- Accept files from the host when creating or updating a mail draft. Preserve existing attachment bytes when rewriting a plain-text draft.

- Document commands for what a person can do in the editor. `doc.format` styles a single phrase and adds strikethrough, superscript, subscript, code, links, clearing formatting, heading level, title style, indent and columns; the office plugin's `doc_format` now offers size, color, highlight and spacing too. New commands set the page, header and footer (`doc_page`), insert comments, footnotes, a table of contents and breaks (`doc_insert_element`), edit table rows, columns and merged cells (`doc_edit_table`), move sections (`doc_move_section`), and remove any of these after approval (`doc_remove_element`).

- The assistant can now see document formatting: `doc.read` accepts `formatting: true`. Replacing a section or selection keeps pictures, fonts, sizes, colors, highlight, underline and alignment the new content does not set, lists what it could not keep in `formattingLost`, and accepts `keepFormatting: false`.

- A new look for the Docs, Sheets and Slides editors: a menu row, a one-row toolbar with "More tools", and pages that follow the host's `--jini-*` tokens. Docs gains free TipTap add-ons and Sheets gains free Univer presets, each an optional peer dependency. Hosts wire their own file actions; see the package README.

- Spreadsheet commands for what a person can do in the editor: cell borders, text rotation, custom number formats and decimal places, copy, move and drag-fill, sorting by several columns, choosing filter values, duplicating, hiding, showing and coloring tabs, reading formatting back, and charts with several series, more chart types, edit and removal. XLSX export keeps borders, rotation, tab color, hidden tabs and charts. Moving, filling and borders run on the grid engine, so the host needs the `@univerjs` spreadsheet packages installed for those three. The office agent plugin now offers the spreadsheet editing commands (`sheet_read_range`, `sheet_format` and others) once the host binds them with `bindSpreadsheetTools`.

- Automatic plugin selection no longer loads a plugin because an everyday word such as "push", "rest" or "run" is one of its keywords. Explicit search is unchanged.

- Document how hosts place a plugin page in the admin sidebar.

- Bundled deploy, media, GitHub, Composio and slide skills no longer forbid shells or vendor CLIs. Render paid changes are allowed once approved.

- Refresh IP address handling in the optional mail proxy dependency tree. Hosts using the mail adapter should refresh their lockfile to pick up ip-address 10.7.4 or later in the 10.x line.

- Say why a Vercel Blob share link is refused and what to use instead. A public Blob download cannot carry `Cache-Control: no-store` or `X-Robots-Tag: noindex`, so the link is still refused. `ArtifactStorePort` gains an optional `unverifiedMessage` that the share service shows in place of the generic verification refusal, and keeps when cleanup also fails. The Vercel plugin no longer suggests adding a Blob token for share links.

- Require semver 7.8.6 or later in the 7.x line for plugin version and compatibility checks.

## 0.7.55

- Warn that scenes and scripts can affect multiple devices in control grant options. Include room names in device, entity and state results and in resource grant options.

- Report the error class on uncertain sends when a supported messaging transport throws. The delivery disposition still requires verification before retry.

## 0.7.54

- Make the plugin memory read tool's description explicit about credentials and permissions.

- Give plugin guidance tools an action-oriented opening that says when to use or apply their guidance.

- Show which process is growing in memory: a new optional `readProcessMemory` read, with a route, the `observability_read_process_memory` tool and a "Memory growth" list on the Resources tab. It has one row per process and compares its lowest early and late readings for total memory, the JavaScript heap, external memory, buffers and SQLite. The resource series also gives the lowest reading of each stretch.

## 0.7.53

- Publishing to Cloudflare Workers or Pages now writes the site's own custom domain into its canonical link, `og:url` and sitemap, instead of `<project>.pages.dev` or `<project>.<account>.workers.dev`. A custom domain is used once it is attached to the project or Worker and Cloudflare reports it live (a Pages domain that is active; a Worker domain bound to this Worker with an active certificate), including on later publishes that do not name it. A check that Cloudflare cannot answer (a rate limit, an outage, a timeout) is retried once after a short wait; if it still fails, the token cannot read the project, or the domain is not live yet, the platform address stays and the publish result says which domain was passed over and why, so publishing again can switch it. If the token cannot read a Worker domain's certificate, the note says which permission to add.

- Publishing to Vercel now writes the site's own custom domain into its canonical link, `og:url` and sitemap, instead of `<project>.vercel.app`. A custom domain is used once it is verified on the project and Vercel reports its DNS as set up. A check that Vercel cannot answer (a rate limit, an outage, a timeout) is retried once after a short wait; if it still fails, or the DNS is not set up yet, `<project>.vercel.app` stays and the publish result says which domain was passed over and why, so publishing again can switch it.

- Warnings about work that does not stop are now saved. There is a new signal kind, `runaway_warning`, an optional store read, `readWarnings`, a `/warnings` route and a read tool, `observability_read_warnings`. The SQLite trace keeps them in a new table, `runaway_warnings`, which is made with its first row and cleared and aged like the other signal tables. A store without these keeps working as before. Warnings are not exported. Warnings in `createObservabilityServer` are now on by default when the store can save and read them, and the `sink` option is optional. Pass `warnings: false` to turn them off. The observability page lists them under Resources, and its first tab shows a warning card while one is still going on. The warning limits can be changed while the app runs. Pass `warningSettings` to the page for a form under Resources, and to the observability tools for `observability_read_warning_settings` and `observability_change_warning_settings`. A new `enabled` setting, on by default, turns the warnings off while the app runs.

## 0.7.51

- A plugin that ships with the engine or the host now keeps its `jini` publisher id in a host that uses its own identity namespace, with no missing-id warning. The host's own section still wins when present, and plugins that a user adds are read through the host's namespace only.

- Switching All day on and off in the calendar's editor brings the typed times back.

- The calendar page shows a range with more than 200 events in full, and says when an event has been saved or deleted.

- Calendar events have an edge in the accent or source colour, so their boxes stand out, in today's column too. In the day and week views an event's tooltip gives its time as well as its title, for cards too narrow to show it.

- A calendar event focused from the keyboard now has a clear 2px ring inside its card, which the all-day row no longer cuts off.

- Calendar cards keep their titles readable: the resize handle lies over the end of a card instead of squeezing the title, cut-off titles on the hours end in an ellipsis, and the handle's bar no longer touches the text.

- Choosing hours with the pointer into the next day no longer scrolls the calendar to midnight, and dragging selected text of an open event no longer logs an error.

- Calendar: closing or saving an event, a form or a delete question puts the focus back on the card or button it was opened from, and after a delete on the view list.

- Calendar: a double click, or a run of quick clicks, on the button that opens a delete question can no longer confirm the delete.

- Calendar: a delete question now opens with the focus on the button that keeps the event, so a second or held Enter cannot delete it.

- Deleting one occurrence or a whole series of a calendar event now shows Cancel before the button that deletes, so a slow second click on the choice no longer confirms the delete.

- Calendar events can be added by clicking or dragging over days and times. A date starts a whole-day event, moving and resizing work in half hours (the end time too), and each of these also works from the keyboard.

- An open calendar event has two buttons that move its end by half an hour, or by a day for an all-day event, so its length can be chosen on a touch screen without opening the editor. Hosts that replace the page's texts can set `endEarlier`, `endLater`, `endDayEarlier` and `endDayLater`.

- A press on a calendar event's end button while the one before is still being saved is no longer lost: each press saves one step, in turn.

- The calendar's day and week views draw each timed event as tall as it lasts, show overlapping events side by side and mark the current time with a line. Event cards stay boxed on today's column.

- Closing a calendar panel in a low window now scrolls the page to the control that gets the focus, while the hours stay where they were.

- Dragging the end of a calendar event exactly 15 minutes, or exactly half way to the next half hour, now behaves the same on a high-density screen as on any other.

- A press on a calendar event's button is no longer lost when a save redraws the panel while the pointer or Space is still down.

- Pressing Space on a calendar panel button, or Escape while one is held down, leaves the focus where Enter would, instead of losing it.

- A second Alt+Left after moving a calendar card from the keyboard no longer leaves the page.

- Events a host adds to the calendar page can be marked movable, with `moveHostEvent` doing the move, and can show details, a note and an action button in the panel.

- Editing or dragging a calendar event keeps the event's own time zone.

- The calendar keeps an open event form, with its typed text, when its events are reloaded.

- Moving a calendar card of the all-day row from the keyboard no longer scrolls the hours away from where they were.

- On a narrow screen, where the week is a list, resizing a calendar event now marks the days it would cover instead of drawing a block over them.

- In a low window, a calendar date or all-day event that is given the focus is scrolled into view also when the hours have been scrolled down.

- Moving a calendar card to another day from the keyboard, so that it leaves the days on show, now keeps the focus on the date it was on and says where the event went.

- The calendar's current-time line passes behind event cards instead of striking through their text.

- Opening a calendar event puts the focus on its details, not on the first button, so pressing Enter a second time no longer shortens the event.

- `mountCalendar` returns controls for the view, date and selection, reports changes through `onChange`, takes a starting view, date and selection, and lets a host add attributes to controls and cards.

- A calendar drag that is let go just after it moves over another hour or day is no longer lost.

- Calendar: after a refused save, delete or move the focus stays where it was, so Escape still closes the panel. Choosing "Whole series" to edit moves the focus to the form.

- Calendar events: `null` for `timeZone`, `location` or `notes` in an update (store or `calendar_update_event`) removes that field, as `recurrence: null` already does. Removing the zone does not move the event.

- Calendar: presses of the end buttons that are still waiting when the calendar is removed are now saved. One that cannot be saved then is reported to the console.

- The resize arrow of a calendar event no longer covers its title in the month view or the all-day row: a long title ends in "…" before it.

- Resizing a calendar event now follows how far the handle is dragged, so a small slip no longer changes its length, and dropping a timed event's handle on a date or all-day row saves nothing.

- Calendar: dragging an event's resize handle no longer moves the event, the new times are drawn while dragging, and a click on the handle opens the event. Titles stay above the current-time line, and a timed event's form says "End" instead of "End (exclusive)".

- While the length of a calendar event is dragged, the preview stays in the event's own column when other events share its time, instead of covering the whole day.

- Calendar: closing or saving a panel opened from a date or an all-day event no longer scrolls the hours.

- The calendar page can show and hide kinds of events, each with a name and colour, and reports the hidden ones so a host can save them.

- Calendar controls are at least 24px tall. An event shorter than half an hour is drawn half an hour long in the day and week views, so it can be clicked; events whose boxes would then cover each other stand side by side.

- The calendar page is available in Spanish, writes times and list dates the display language's way, and takes a `messages` option that replaces any of its texts.

- Document the `domutils` override an app needs with mailparser, for GHSA-42h4-gpjh-8xhf and related advisories.

- Import presentations as editable slides through a host reader and picture storage. The page can import multiple presentations and reports omitted charts, drawings and pictures.

- Save supported spreadsheet structure and formatting changes as small revision-checked patches. Grid captures remain available for changes that the incremental patch cannot express.

- Add `@jini-ai/agent-plugins/observability`: one skill that teaches the assistant to investigate what an app recorded (which read tool answers which question, how far to trust a figure, and how a person sets up export). Text only, no code.

- Records that are lost are now counted and shown.

  - The overview shows how many records were not saved and how many were not sent, and a new read tool,
    `observability_read_losses`, returns the first number. Hosts wire `losses` on the routes and the client.
  - The loss counts also give what the store has written down over all runs (`inStore`), so a restart does not read
    as none.
  - A reported error that cannot be read is counted as lost.
  - Records dropped when export settings change, and writes refused after shutdown starts, are counted.
  - The browser-events route keeps a batch that holds an event of an unknown kind: it skips that event and
    counts it, instead of refusing the batch.
  - A log record or line too long for its size limit is cut and marked ` [cut]` instead of dropped, and
    `cutCount` on the log buffer and file sinks says how often.
  - When the host's ID port fails, the error reporter mints a unique ID rather than giving every such
    failure the same one, if the host passes it a `randomHex` source. The SQLite trace store does the
    same for a row that arrives without one.

- A self-test of error saving replaces the test-error action. It saves one made-up error holding a made-up
  secret and email, reads it back by its error ID, checks the masking and sends nothing outside this machine.
  The marked row is left out of error lists, counts and export. `createObservabilityServer` offers it as
  `selfTest`, and `ObservabilityReader` has a new optional `readError`.

  Hosts must change their wiring:

  - The tool `observability_send_test_error` is now `observability_run_self_test`, and takes `runSelfTest`
    instead of `sendTelemetryTest`.
  - The route `POST .../system/observability/test-error` is now `.../system/observability/self-test`
    (`observabilitySelfTestRoute`, dependency `runSelfTest`), and the status flag is `canRunSelfTest`.
  - The admin screen's API, port and types are renamed to match.

  `createTelemetryTestProbe` is still exported for a host that wants to check its outside providers.

- The PDF pages show an error's own message with its code instead of a generic line, and no longer print the document id as if it were an error id.

- PDF signing: removing a field from its settings can now be undone, as removal from the page can. After a removal the focus moves to the undo button, which also shows when the removed field was the only one.

- The PDF field settings, deck rename and deck style panels take focus when they open, close on Escape and return focus to the button that opened them.

- A date picked on the PDF signing screen is written in the field's date format instead of as year-month-day.

- The Office PDF page can now show one file without the Library list. `loadPdfFile()` from `@jini-ai/agent-plugins/office/pdf` returns `mountPdfFile({ root, id, title, transport, ui })`, the `PdfFile` component for React hosts, and `createPdfBridge`. The module now ships type declarations for it and for `loadPdfPage`.

- A workbook with too many cell styles to show in the editor still opens without them, and the spreadsheet page now says so, including which changes an exported file will not carry.

- The observability and error boundaries skill names `@jini-ai/observability` instead of the old `@jini-ai/diagnostics/observability` subpath. It also gives the current rule for error text: an error's type, code, message, stack and causes go out, masked by `redactErrorText`; output of a failed tool is not error text.

- The PDF page's TypeScript declarations take the bridge, UI, view-state and file-sheet types from the host, so they type-check without `@jini-ai/office`: `loadPdfFile<{ bridge: PdfBridge; ui: DocumentsUi; viewState: PdfViewState; fileSheet: ViewerFileSheet<ReactNode> }>()`.

- Choose a signing date from the calendar, keep field settings drafts while switching fields, and draw smoother signatures. Retry a failed PDF list, see simpler error messages with diagnostics, and let the host set whole-file and page-count size limits.

- The searchable excerpt of a plugin summary now ends after a whole word.

- The plugin screens read the list again after a refused enable, disable, remove or install. The server can save a change and then fail a follow-up step, which left the screen showing the old status until a manual refresh.

- A plugin is now found by subjects named later in its short description, not only in its first ten words.

- Find installed plugin guidance using its short summary, keep matching action tools ahead of guidance, and distinguish accessibility from access control.

- The spreadsheet editor resends the whole grid only when the store refuses a partial save as invalid data, not after any other failure.

## 0.7.50

- Calendar stores now publish `calendar.event.changed` when an event is created or restored, so an open page and other subscribers see it without a manual refresh. A failing subscriber is reported and does not fail the save.

- Calendar stores can now import saved events and empty a Trash. `importEvents` keeps each event's id, etag, updated time and deleted state, can be run again safely, never overwrites a saved event and reports what it refused. `purge` removes an already deleted event for good. Deleting an event returns its etag and deletion time, from the delete tool as well, and the `calendar.event.deleted` change carries the etag. The in-memory store now keeps deleted events, so it supports `restore`, `purge` and `importEvents` like the SQLite store.

- One saved calendar event that cannot be read no longer makes the whole date range fail to load. The list returns the other events and names the skipped ids, through the store's `report` and `onSkipped` callbacks and a `skipped` field in the list tool's result. Reading, changing or deleting the damaged event is still refused.

- Ship types for `calendar/lib/sqlite-store.mjs`, and add `publish`, `report` and the `CalendarChange` type to the calendar store options.

- The SQLite calendar store now has a synchronous form, `createSqliteCalendarCore`, with `get`, `tombstone`, `list`, `remove`, `restore` and `purge`. A host can delete, restore or purge an event inside its own database transaction, where a refusal is thrown before the commit. It publishes nothing, so the host publishes the change after its commit.

- The Expo guide example that saves a base64 image now waits for the file write, which returns a promise since Expo 58.

- Keep schedule actions on one row in narrow panes and keep calendar event times visible in compact month and week views.

- Reuse the installed identity scan during bundled seeding. A single-plugin toggle can opt out of dependency warnings and read only that plugin.

- The note listing enabled agent plugins now stops adding full rows at 8 KiB. Plugins beyond that are named by id, so all stay loadable.

- An install is refused with `IDENTITY_UNVERIFIABLE` (and retried first) when an installed plugin cannot be read, instead of leaving it out of the duplicate-id check. Uninstall, superseded-revision pruning and update recovery now take the workspace identity lock before the plugin lock, so they cannot change packages while an install is checking them.

- Use the host’s primary button fill and text colors for primary actions in the workspace integration panels.

## 0.7.49

- Keep a stable calendar status line and show the add icon when a day is hovered or focused. Adjacent dates in the month grid use plain day numbers.

- Format fractional chart values as percentages on axes, labels, and tooltips with an optional percent style.

- Show failures from composer capability sources and allow retry while keeping available choices visible.

- Closing an Agent Plugin's memory dialog with unsaved text now asks before discarding it (close button, backdrop and Escape). A host that passes its own memory hook returns `dirty` to get the prompt. The preview modal no longer reacts to Escape pressed inside a dialog stacked on top of it.

## 0.7.48

- Installed plugins are no longer re-read on every call. An unchanged package is walked once per process (each listing still reads the directories, so installs, removals and edited manifests made by another process are seen), concurrent callers share one read, and a failed read is not kept. Listing or resolving one plugin reads only that plugin's folder. New on the lifecycle: `setAgentPluginsEnabled` applies many on/off decisions from one listing and writes only the ones that change something; `listInstalledAgentPluginsWithState` returns installed plugins with their verdict; `isAgentPluginEnabled` reads only the activation record; and `readAgentPluginsRevision` is a cheap cross-process value that changes when installed or switched plugins do (for the workspace or for one scope), and with installed skills when the host passes their folders as `skillRoots`. `listInstalledAgentPluginNames` returns ids and verdicts without reading a manifest or guide. It and `listInstalledAgentPluginsWithState` take `pluginId` (look up one) and `enabledOnly` (off plugins are not read). `findTrustedPluginPackages` takes `listed`, the unnarrowed result of `listInstalledAgentPluginsWithState`, to judge it without listing the disk again. `seedBundledAgentPlugins` takes `pruneSupersededBundled` (off by default) to remove earlier builds' revisions of bundled plugins. A copy is removed only when its files still pack to its own digest, so edited and user-installed copies stay, as does everything for a plugin with an unfinished update. Seeding no longer reads, hashes and packs a bundled plugin when neither its shipped folder nor its published copy changed since the last start, judged by a stat stamp of every file in both. Inside an `.asar` archive it always packs unless the host passes `sourceVersion`, which must change whenever the shipped files do.

- The README has a template for an app playbook plugin: how the app works, request routing and pitfalls, loaded on every turn with `alwaysLoaded`.

- Chart specs take `format.precision` (and `axes.*.format.precision`), the most fraction digits a chart label shows. With `notation` set too, a donut's centre total reads like its legend and tooltip. The data table still shows exact values.

- Keep file action tooltips short while retaining the file name for assistive technology.

- Put file names above dates and actions in narrow file lists and give rename fields a full line.

- Give file search a legible placeholder, a stronger outline that includes the icon on focus, and a full row on narrow screens.

- The PDFs list has one way to add a file, the drop area: the description line and the "+" button that repeated it are gone, along with the `.jini-office-pdfs-pick` rule.

- Plugins can be switched off per host-chosen scope: a stored off record, `setScopeAgentPluginEnabled`, a `scopeFor` option on the tool gate, search, connect and executable tools, and `listToolIdsHiddenForScope`.

## 0.7.47

- Add `@jini-ai/agent-plugins/site/bundled-selection`: `readBundledPluginSelection` validates a host's parsed bundled-plugin selection file (shipped packages, default-enabled and "soon" plugins, retired ids) and reports the offending row and field with a typed error. It imports nothing, so build scripts can use it.

- The calendar can show read-only events supplied by the host: pass `hostEvents(range)` and `openHostEvent(id)` to `mountCalendar`. Without them nothing changes.

- Calendar: day and week views have an hour axis, and dragging an event onto an hour moves it to that time. Month cells with more than two events show a "+N more" button that opens the day. View names follow the locale and can be replaced with `viewLabels`.

- Changing or deleting a calendar event now needs its current title and start (`currentTitle`, `currentStart`), and is refused when they do not match. Changing a repeating remote event also needs `scope`.

- Days from the previous and next month in the calendar month view now show their month.

- The Gmail plugin can list, read and delete drafts, and attach a file to a draft when the host supplies a files port.

- The mail send card lists attachments (name, type, size), and sending is refused when they differ from the approved review.

- The refusal for a switched-off plugin now says to switch it on with the host's plugin tool, or ask the person when there is none, then try again. Hosts can supply their own wording with the new `inactiveMessage` option.

- New `listInstalledAgentPluginSkills` returns the skills inside installed, active plugins (id, name, description, plugin), for a host to show.

- The mail send card shows the message text, marks how much was cut when it is long, and says whether an HTML version exists and whether its text differs. Sending is refused when either differs from the approved review.

- Office list pages: the PDF list keeps space around its search box and leaves out the page count when it is unknown, and the Docs and Spreadsheets lists draw the search icon inside the search box with matching name fields.

- Office hosts can leave out features they do not have. `StickyBoardUi.tasksAvailable: false` hides the To-do conversion, and `createStickies` no longer requires `createTask` (converting then fails with `missing-capability`). `DocumentsUi.signingAvailable: false` shows PDFs with form filling and no signing, including no signing badges or wording in the PDF list. Both default to the previous behaviour.

- Closing or reloading the tab, or closing the app window, no longer loses the last Docs, Slides or Spreadsheets edits. The Office page holds the window once and saves. If the save fails, the next close goes through. The Slides editor takes an optional `guardClose` port for this.

- The spreadsheet page offers "Load latest version" when a save is refused as stale, and lists the unsaved cell values so they can be applied again.

- The bundled guides now require Orc-BASH for every feature in React and Expo apps, in one `core/<feature>/` layout shared by web and phone.

- Enabling a plugin no longer provisions a server that its own manifest names as an OAuth `proxyServer`, and turns off the row an earlier enable created for it. Hosts that sign in through the proxy pass `includeLoginProxyServers: true` to `createAgentPluginLifecycle`.

- Looking up an installed plugin no longer reads every superseded revision on disk. A plugin with a readable shipped copy has only that copy indexed, and a plugin page file reads only the plugin it belongs to. A host that builds `findTrustedPluginPackages` itself should forward the new optional `pluginId`; passing the lifecycle's function through already does.

- Plugin pages can opt into versioned page-file addresses with `versionedAssets`, served with an immutable private cache header. A request naming a revision other than the active one is refused.

- The Recharts skill now says the provider draws several series, negative values, axis titles and number formats, so the assistant stops treating those charts as unsupported.

- Deleting a schedule is now its own tool, `scheduler_delete`, marked destructive because the run history goes with it. `scheduler_cancel` only stops a run and requires `runId`. A host that lists tool names must add `scheduler_delete`.

- `mountScheduler` takes `showRunLimits: false` to leave out the "Run limits and spending" section; the page then sends no limits or spending settings.

- `mountScheduler` takes `locale` and `translate`, like the Office page. English is the default and Spanish is built in.

- The default slide toolbar keeps Delete deck in the three-dots menu, away from Present. Slide HTML starts collapsed, and the packaged Slides list no longer repeats the page title on screen.

- Spreadsheets can rank which columns predict a chosen column, and a rejected argument is now named in the error.

- Web search now reports a search engine's human check as `SEARCH_HUMAN_CHECK` with plain text, instead of an unrecognized results page. It does not try to get past the check.

## 0.7.46

- A plugin tool called with a chat attachment ID that lacks its `attachment:` prefix now says so, instead of reporting the attachment as unavailable. The Spreadsheets tools and skill state the full form.

- Save unsaved Docs and Spreadsheets edits when their page closes, including a cell that is still being edited.

- A plugin update that changes its MCP server address or sign-in mode now reaches sites where nobody has edited or signed in to that connection. Saving a menu without `expectedVersion` answers 400 naming the field, instead of a "modified concurrently" 409. Creating a post or page with an HTML body answers 400 naming the call that stores it, instead of 201 with an empty body.

- Served plugin modules have every relative `.mjs` import renamed, including ones that follow a regex literal or a nested template string. A module that cannot be parsed is refused.

- The Slides presenter and pop-ups fit the window in a host page without a CSS reset, so the exit button is no longer cut off. A deck opens from the list again after leaving it through the Slides tab.

- Dragging a slide shows its thumbnail under the pointer. `SortableGroups` takes an optional `renderPreview`.

- Slides can be dragged into a new order in the packaged Slides page. Hosts using `@jini-ai/office` directly can supply the new optional `SlideSorter` port, and `useDeckEditor` has `moveSlideTo`. `SortableGroups` accepts `menu={false}` and an `overlayContainer`.

- Full screen in the slide editor fills the screen with the editor alone, not the host page, and covers the window where the browser refuses.

- The Slides editor draws its commands as icon buttons with an export menu. Hosts can rearrange it with `DeckEditor` children and the new `Deck*` parts, build their own screen with `useDeckEditor`, or start from `createDocumentsUi`. The packaged page accepts a `toolbar` option.

- The Slides editor saves an open draft when the user leaves it, instead of dropping it. Opening the deck again waits up to ten seconds for that save. If it fails or takes longer, the Office page says so, or the new `onSaveFailed` option of `mountOffice` receives the error and the deck's id and title.

- A deck opened from the file list stays open after it is renamed, adding or duplicating a slide selects the new slide, and saving no longer shows the old text for a moment. The Slides export menu stays on screen when the toolbar wraps.

## 0.7.45

- Give the Office Docs and Spreadsheets list pages one shared layout with search, All, Recent and Trash filters, and empty, loading and error states. New, rename, duplicate, Trash and restore are opt-in: Docs takes the tool names the host provides (`createDocsPage({ tools })`), and Spreadsheets takes host functions (`createSpreadsheetPageAdapter({ actions })`).

- Let a host tell the open spreadsheet page that its workbook changed elsewhere, so that the page shows the new revision.

- Import Markdown and plain text files into Docs as well as Word files.

- Accept and read UTF-16 text files that start with a byte order mark, such as tab-separated CSV exports from spreadsheet apps and ad platforms. `detectUnicodeEncoding` in `@jini-ai/core/text` names the encoding.

## 0.7.43

- Remove the `@jini-ai/agent-plugins/spreadsheets/duckdb` export. DuckDB is replaced by SQLite; use the SQLite-backed spreadsheet query entry instead.
- Standardize calendar arrow sizes, keep resize handles inside event chips, and apply a uniform themeable fill to adjacent-month cells.
- Align the calendar weekday row and day columns, stabilize month rows, and give navigation controls view-specific labels.
- Calendar week and month views now follow the display locale’s first weekday by default and accept a `weekStart` override from Sunday (0) through Saturday (6).

## 0.7.31

- Publish Higgsfield Media 1.2.1 with the OAuth host contribution, async media guidance, and a standalone stdio proxy for hosted tool discovery and calls.
- Advance Calendar to 0.1.3 and Cloudflare to 0.3.7 to publish their existing bundled payload changes.

## 0.7.24

- The Agent Plugin tools file parser (`parseAgentPluginToolsFile`) no longer limits the number of declarations (was 128), the description length (was 8000 characters) or the input schema size (was 64 KiB). Oversized schema `examples` are kept instead of being dropped with a diagnostic. The name pattern, the `.mjs` module rule, the object-schema rule, the non-empty description and the at-least-one-declaration rule still apply. The refusal texts changed to `tools must list at least one declaration` and `tool '<name>' needs a non-empty description`.

## 0.7.21

- Publish the react, expo-rn, design-taste, database, operations and ai-engineering guide plugins, each as its own subpath (`@jini-ai/agent-plugins/<name>` resolves to its `plugin.json`, and `<name>/*` to its files). Update software-engineering from 0.2.1 to 0.4.3; its system-design skill no longer ships the two references adapted from the unlicensed yennanliu/CS_basics. Each plugin carries its own LICENSE, NOTICE and THIRD_PARTY_NOTICES.md for the skills it vendors. The React bindings keep their `./react/...` entries; the new `./react/*` pattern only adds the guide's files.
- Update Calendar to 0.1.2 so the month view stays a 7-column grid down to about 24rem wide, with single-letter weekdays and truncated event chips, and only becomes a one-column list below that.
- Document that hosts must declare the plugin layer order before any other `@layer`, so a host `overrides` layer is not sorted below `jini-plugin`.

## 0.7.20

- Align the package version with the 0.7.20 release. No API changes.

## 0.7.19

- Update Cloudflare to 0.3.6 for Pages subdomains managed by external DNS.

- Scope plugin styles to their mounts and support persistent look choices, live host tokens and isolated mounts.
- Update Calendar to 0.1.1 so its controls use the plugin layer. Hosts can override the controls through their own layers.

## 0.7.18

- Add the Calendar plugin, including its UI, event tools, recurring events and exports.

## 0.7.16

- Parses the `alwaysLoaded` manifest flag and excludes it from the one-shot preflight gate; credential-save tool wording update.

## 0.7.15

- Plugin persistent-state and memory locks held by an owner of unknown liveness go stale after 30 seconds.

## 0.7.44

- `mountOffice` forwards `deleteDeck` and `onRequestDelete` to Slides. Calendar event details show local dates and the last included all-day date. Catalog re-pinned.

- Enabling an agent plugin now works on a connection that grants every tool ("*"). Each plugin tool's "Use when" line comes from the plugin's own description. `toolPermission` is optional, deprecated and ignored.

- Restore search keywords and example requests dropped from tool metadata.

- Carry operator disable decisions over bundled plugin renames and splits while preserving explicit successor choices and keeping shared successors active when an active predecessor needs them.

- Give the eight scheduler tools titles, search keywords and example requests so tool search finds them.

- Keep installed guidance tools' descriptions short regardless of the number of skills. Search still finds tools by skill name, and guidance responses still list the available skills.

- The package installs `semver`, `@cfworker/json-schema`, and `yauzl` itself. The ZIP adapter still accepts the host-provided reader implementation.

## 0.7.7

### Changes

- Bundle the AINSEP browser plugin for working with browser tabs shared through the local companion.

## 0.7.6

### Changes

- Use safe diagnostics for automatic plugin and plugin-memory failures.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, CMS-host→Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Register the ffmpeg transcode plugin and coordinate layout migration, upgrades, seeding, and restore under one workspace lock.
- Treat failed token probes as unavailable and handle malformed GitHub responses and memory lookups safely.

## 0.7.2

## 0.7.1

## 0.7.0

### Minor Changes

- c393010: Publish the A2 mail seams: platform exposes `toPluginHttpClient`, `fromPositionalMailer`,
  `toPositionalMailer` and `createProviderMailer`; agent-plugins exposes
  `createMailContributions`, `createMailCatalog`, `createMailConfiguration`,
  `createMailSelection` and `createHostMailer`.

  Hosts inject `parseSetup` and their credential-label policy. The legacy raw-only
  `parseMailAdaptersFile({ raw }, optional)` call remains supported through a local
  validation boundary, preserving declared setup validation and v1/v2 descriptors.
  Provider-status and credential-save factories also require host wording and catalog
  provenance so a second host supplies its own navigation without changing the first host's bytes.

- ce9e9dc: Expose the injected API host and connection sign-in flow from integrations/api-connections,
  and the persisted plugin-state store from the universal agent-plugins/admin-surfaces entry.
  Hosts bind their existing storage, state, callbacks, links, app identity and wording.
- 1838089: Add the core-vault-only AdminSurfacePluginStatePersistence contract and API-host runtime
  ports for an already-built state store, callback inbox/path, loopback receiver and exact
  host messages. Sign-in links and model-facing refusal wording are host-supplied.
- df2698c: Declare local executable-tool contribution, approval and capability ports and the complete admin-surface connections host contract. Hosts retain their contribution registry, frozen accounts, token memory, saved connection keys and error constructors.
- 4044fe3: Expose host-injected executable tool registration/disclosure/capabilities and admin-surface connection adapters through two explicit public subpaths. Hosts supply registries, approval policies, saved keys, errors and account services while keeping the original shared state and token custody.
- 0ccd93c: Expose the portable plugin connect, token-card, token-import, default-grant and tool-rename APIs through the existing `connect` entry. Hosts supply card identity, approval and exchange lifecycles, canonical stores and projections, activation owners, token validation and product copy. No new package dependencies are introduced.
- a6e4a75: Remove the copied mail setup parser from `@jini-ai/agent-plugins/lifecycle/mail` (owner-approved deletion of `legacy-mail-setup.ts` and its test); setup validation is owned by the host runtime. `parseMailAdaptersFile`'s `parseSetup` stays optional, but **a raw-only call (no `parseSetup`) now refuses every schemaVersion 2 descriptor** with exactly `{ ok: false, reason: "this host supplies no mail setup validator" }` instead of validating it with the copy. This approved raw-only v2 refusal is the only behaviour change: schemaVersion 1 files still parse without a validator, and hosts that inject a validator (for example `parseMailProviderSetupProperty` from `@jini-ai/platform/mail`, as `contribution.ts` already passes from the host) see identical results.
- 42cfff7: `registerAgentPluginExecutableTools` (`@jini-ai/agent-plugins/connect/executable`) now takes a required `toolPermission: string` in its required object and authorizes every plugin tool with that permission instead of the fixed `admin.assistant.use` name. **Breaking for direct registrar callers:** a caller that builds `AgentPluginExecutableRegistrationRequired` itself must now pass the permission its own RBAC grants (there is no default). A host that wants the previous behaviour passes `toolPermission: 'admin.assistant.use'`; the refusal shape on denial is unchanged.
- 1cf0306: Expose host-wired credential card builders, credential-save routing and card metadata operations, and provider-status tools. Hosts supply app identity, reviewed tool metadata, permission names, validation errors and public-field policy.

### Patch Changes

- fedca02: Add the entries `@jini-ai/agent-plugins/lifecycle/host-tools` and `@jini-ai/agent-plugins/lifecycle/mail`. `@jini-ai/user-management` declares `@jini-ai/oauth` as an optional peer. The new entries are empty for now; their contents arrive in later releases.
- 11ce174: The `search_agent_plugin_local` description no longer names host tools. A host passes its own tool names through `messages.searchHostTools` (`inventory`, `setEnabled`, `loadGuidance`); `agentPluginSearchToolCatalog` takes the same `messages` as its optional argument. Without them the text is neutral.
- 291a220: Read portable plugin metadata with legacy compatibility, ship host-neutral guidance, and regenerate agent catalog payload digests.
- 699b478: Expose six type-only contract areas in core and retain existing type exports. Reconcile card contracts with the complete UI presentation shapes so hosts can wire package objects without cross-package type imports.
- Updated dependencies [7dd0dbb]
- Updated dependencies [8fe045b]
- Updated dependencies [c393010]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/commerce@0.7.0
  - @jini-ai/core@0.7.0
  - @jini-ai/platform@0.7.0

## 0.6.23

- Security hardening.

# Changelog

## 0.6.22

- Lifecycle exports `classifyBundledPluginFile` (byte-identical bundled files skip the scan; plugin dev files stay out of exports), `agentVisiblePluginCandidate`, `createVersionedPluginActivationReader` and `planAgentPluginToolGrant`: off plugins show agents one catalog line, and one approval turns on the plugin with its declared tools.
- Cloudflare forms receiver validates submissions and handles personal data more strictly. The Vercel target reports a failed deployment as failed.

## 0.6.19

- A plugin's state lock left by a killed boot no longer keeps that plugin off on every later boot after the machine's hostname spelling changed (macOS `.lan`/`.local`): the node process port records the kernel boot (`bootIdentity`), so the platform lock can prove the holder was this machine's and reclaim it once its pid is dead.
- Tests: the hosting plugins' identical `vitest-compat.mjs` (3 copies) and `fake-deploy-host-kit.mjs` (4 copies) are one shared test-only copy each under `packages/agent-plugins/__tests__/` (never published). Cloudflare's doubled DNS-marker and Pages-config comments are merged.
- Google Workspace: a Sheets `batchUpdate` with more than one request is never replayed after an unknown outcome. Each request was judged replay-safe alone, but Google applies them in order, so a retry of "copy A1 to B1, then set A1" changed B1.
- Security: reinstalling a plugin whose digest directory already exists compares that directory's bytes with the verified archive before reusing it. A same-build reseed used to keep an operator-edited bundled revision selected as shipped code; a modified copy is now kept aside under a `.modified-*` name (never indexed or selected) and the verified bytes are reinstalled.
- Railway's deploy-config generator refuses an `env` value containing a newline or control character (C0, DEL, C1) with an error naming the variable. Before, it printed the raw LF or NUL into the copy-paste `railway variables set` command. The error never echoes the value.
- Add the portable Shopify catalog and checkout skill under `@jini-ai/agent-plugins/shopify`; host collection tools, markup and domain routing stay in the host overlay.
- Pin Fly's portable template safety settings: operator placeholders, secret-free app configuration, single-machine defaults, serialized deploys and repository-secret token wiring.
- `charts-recharts` and `charts-echarts` declare `provides: ["chart"]` (the kind their provider draws), so capability lookup and automatic-use ranking find the chart faces.
- Plugin-folder suites (`<id>/**/__tests__/*.test.mjs`) are node:test files: the root `test:agent-plugins:content` script runs them and this package's vitest config no longer collects them. Shipped plugin `.mjs` modules are under the root `complexity:strict` gate.
- Every Jini agent plugin now ships in this package as a subpath: `@jini-ai/agent-plugins/<id>`
  resolves to `<id>/plugin.json` and `@jini-ai/agent-plugins/<id>/*` to its files (ui-ux-design,
  slide-design, the hosting, mail, search, login, workspace, media and chart faces, and the
  posthog/sentry/opentelemetry setup faces). There are no per-plugin `@jini-ai/plugin-*` packages
  for agent plugins; `__tests__/` folders are not published.
- Bundled seeding no longer prunes other revisions of a plugin. Reseeding kept deleting an
  operator-edited, uploaded or older bundled same-name copy; every copy now survives and the
  bundled-digests ledger selects the build's revision. `installAgentPlugin` takes
  `{ pruneSupersededRevisions: false }`; explicit install, update and replace keep pruning.
- `zipCustomizedAgentPluginFolder` gives the fork `local/<name>` under every host key that
  declared an id (and under the requesting host's key even when none existed), and removes
  `renamedFrom` and `supersedes` from every key, not only the requesting host's.
- README documents the extension-namespace policy: one `extensions` key per host.
- slide-design review checklist matches the chart guide: a compact legend is fine when direct
  labels would collide, and only magnitude bars and columns must start at zero (waterfall change
  bars float).

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.15

### Minor Changes

- Add opt-in plugin source suffix exclusions and test-file inclusion. Explicit allow-paths and their ancestors now override name exclusions, while excluded descendants and suffix exclusions still skip. Default packing stays unchanged when the new options and conflicting allow/name rules are absent.

  Export ResponseLimitExceededError with limitBytes from platform/fetch-with-timeout and the platform root. Guarded response-text overflow throws this RangeError subclass; invalid caps keep plain RangeError and existing truncation behavior is preserved.

  Accept jsdom 26 and 27 as optional CMS peers alongside 25; media uses DOM APIs shared across these versions.

- Breaking package-surface change for the fixed 0.6.15 release: remove the bundled
  ui-ux-design files and wildcard export from @jini-ai/agent-plugins. Hosts must
  use @jini-ai/agent-plugins/ui-ux-design to resolve its plugin.json
  export, stage that payload and seed through the existing Agent Plugin lifecycle.
  The lifecycle implementation remains in @jini-ai/agent-plugins. Inner plugin
  version 0.4.6, deterministic packing, digest selection and operator activation
  decisions are preserved. Host wording reconciliation and cutover follow later.

## 0.6.13

### Patch Changes

- 2dd5b11: Exclude `__tests__` directories and `.test.`/`.spec.` files from bundled plugin archives so installed runtime contents and their digest are unaffected by test-only changes.
- 7479159: Tighten diagnostic identifier exemptions and ignore ordinary header values shorter than eight characters during exact-secret masking (credential headers are masked at any length; exact secrets still match inside other text but never inside a credential label, URL scheme, secret-named query parameter or existing redaction marker, so they cannot split another credential's label). Keep null tool schemas informational. Preserve safe reader refusals for explicit plugin skill/file requests and use host-formatted plugin tool pointers for relevance, deferred instructions, and supporting files (optional for automatic use; omitted when the host supplies none).
- 0728914: Engine guard clean-up (`pnpm guard` 106 -> 0): layer, subpath-isolation and module-state findings fixed by moving
  shared contracts to their owners instead of reaching across domains. Additive public API: `@jini-ai/core/filesystem`
  (guarded-reader contracts), `useFetchQueryScope` from `@jini-ai/ui` fetch-query (per-provider query scope),
  `@jini-ai/chat/react` re-exports of the accepted-input, run-state and agent-plugin chat-state helpers. The Claude
  filesystem probe cache in `@jini-ai/agent-runtime` is instance-owned. No behaviour change intended; host-facing
  breaks are listed in `owner-store-to-server` and `guard-host-ports`.
- 6ecbdb2: Add optional bundled plugin selection, packing limits, link policies, and canonical file digest snapshots, with shared or per-source seeding options. Existing packing and seeding defaults are unchanged.

## 0.6.12

## 0.6.11

### Patch Changes

- Tool inputs apply a sole near-miss and declared input aliases; plugin-load outcomes are reported; `web_fetch` reads SVG/JS as text; `content_read` suggests its resource first; the browser falls back to system Chrome.

## 0.6.10

## 0.4.8 — 2026-10-22

- 2026-10-22: Provider contributions refuse failures by default (core peer floor ^0.4.9), durable update transaction for operator-installed plugins, coverage.

- `./lifecycle`: `defineProviderContribution()` wraps `defineExecutablePluginContribution` so a bundled plugin can contribute a provider for `@jini-ai/core/provider-registry` (id checked before import), and `contributeProviders()` merges loader and registry refusals. Needs `@jini-ai/core` with `./provider-registry`: the peer range is raised to `^0.4.9` (the first core release carrying that subpath), so release core 0.4.9 before this. Without recovery policies, an unreadable manifest, a throwing module/validator/parser or a hostile descriptor is now a refusal line (never a throw), so one broken plugin no longer discards the healthy contributions loaded with it.

## Unreleased — compatibility and advisory requirements

- Uses `semver`, the same library as site plugins (`@jini-ai/plugins` checks `sdkRange` with
  `semver.satisfies`), for `hostRange` and update ordering. Declared the way site plugins declare it
  (optional peer + dev dependency, as `pnpm guard`'s subpath isolation requires): hosts that parse
  manifests or use `./lifecycle` must install `semver@^7.6.2`.
- `extensions.<ns>.hostRange` is checked against `AGENT_PLUGIN_CONTRACT_VERSION` (the host's Agent
  Plugin contract, not an app version). A malformed range is listable with a parse warning but is
  incompatible: `setAgentPluginEnabled({ enabled: true })` throws `AgentPluginHostIncompatibleError`
  (`PLUGIN_HOST_INCOMPATIBLE`). Disabling is never refused.
- `extensions.<ns>.requires` (capability ids) is advisory and computed live from other active
  plugins: enabling returns `warnings: ['Needs <cap>']`; disabling a provider returns
  `'<dependent> needs <cap>'`. Never blocks.
- `setAgentPluginEnabled` now runs under the per-plugin state lock shared with install/update/uninstall.
- `planAgentPluginUpdate()`: manifest semver orders releases, the digest identifies bytes.

## 0.4.7 — 2026-10-15 — folder uploads share one ZIP encoder

- New `./folder-zip` (universal): `zipFolderFiles()`, the binary-safe stored-mode folder encoder,
  moved here from the first host's admin so browser and server folder installs pack identically.
- New `./folder-zip/node`: `zipLocalFolder()` reads a local folder into that same encoder. Refuses
  symlinks and special files, bounds entries (4096) and bytes before reading, and sorts paths so the
  same folder always packs to the same digest.
- The bundled `ui-ux-design/plugin.json` declares its version (abb0009e).

## 0.4.6 — 2026-10-13 — skills' supporting files are readable

- New `createSkillFileReader()` and lifecycle `readInstalledSkillFile()`: read `SKILL.md` or a
  supporting text file (`references/…`, `examples/…`, …) relative to one skill folder, with a sorted
  `files` inventory. Refused: `..`, absolute or drive paths, symlinks resolving outside the skill
  (including sibling skills), non-text extensions, binary or invalid UTF-8, files over 256 KiB.
  Refusals return a note naming the valid files; no host path ever appears in output.
- Run-start injection lists supporting files relative to the skill folder instead of absolute host
  paths, and points at the plugin tool's `file` argument. Activation-read refusals no longer echo
  the native error (which could name a host path).

## 0.4.5 — 2026-10-12 — retirement waits for usable successors

- `retireBundledAgentPlugins()` (and so the boot seeder) keeps a retired bundled plugin until EVERY
  successor is installed at the digest `bundled-digests.json` records for it. Before, a successor
  whose seed had failed still got an activation record and the predecessor was removed — a switch
  with no code behind it. The kept plugin's outcome is `failed` with the reason; the next boot retries.
- `retiredBundledPlugins` (and the `retired` option) may list several successors for a plugin split
  across them; such outcomes carry `successorIds` and, when retired, per-successor `successors`.
  Single-successor outcomes are unchanged.

## 0.4.4 — 2026-10-12 — Agent Plugins 1.1.0

- `parseAgentPluginManifest()` / `parseAgentPluginMcpConfig()` (and so the installer and MCP
  projection) select the grammar by `$schema` and accept Agent Plugins 1.1.0 identifiers alongside
  1.0.0. 1.1.0 changes only the version identifiers, so both map to the same validator; 1.0.0
  behavior is unchanged. When a `plugin.json` is supplied, `mcp.json` must target the same version
  (§10).
- Forward-compatible within major 1 (owner decision): an unknown 1.x (e.g. 1.2.0) is validated with
  the newest known (1.1.0) grammar and reports one warning naming the version. A different major
  (2.x, 0.x) is refused as an unsupported major version; a non-canonical `$schema` is refused with
  the accepted identifiers listed.

## 0.4.2

- Use shared plugin identity metadata with a required `@jini-ai/core` peer at `^0.4.2`. Repair identity-lock publication syntax and isolate unreadable or invalid installed manifests with warnings so one damaged install cannot block healthy installs or bundled seeding.

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.4.1).

## 0.4.1 — 2026-10-04

- Layout B per-plugin state with a build-free `@jini-ai/agent-plugins/persistent-state` entry; migration completes after quarantining rejected entries.
- A directory-shaped ZIP entry with a symlink mode is still treated as a symlink.

## Unreleased — lifecycle consumer adoption

- Expose narrow `createAgentPluginActivations(required, optional)` composition without
  requiring unrelated network, layout or federation ports.
- Supply raw transport entries to the optional metadata reader, including servers with
  no declared extension, so hosts can translate legacy fields through the shared validators.
  Malformed declared extensions still exclude the server before translation.
- Preserve the original lifecycle validation, integrity, streaming, symlink and durability
  rationale alongside the canonical implementations; move the URL-install real-HTTP/ZIP
  integration suite into the package and add paired metadata-translation regression cases.

## Unreleased — lifecycle test compilation

- Preserve copied test timeouts and conditional skips through Vitest registration.
- Match the native process signal mock type, retain assertion-based result narrowing, and allow explicitly unset delivery-mode environment fixtures.

## 0.4.0 — 2026-10-02

### BREAKING

- Generic locking moved to platform/fs/file-lock, lifecycle ports use core primitives, and the product-specific theme plugin was evicted. The neutral ui-ux-design plugin remains bundled.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## Unreleased — canonical lifecycle effects

### BREAKING

- Product-specific theme assets are no longer bundled or exported; products own these assets.
- Remove the local exclusive lock, lock passthroughs/errors/constants from lifecycle, and filesystem/handle wrapper factory/types. Use platform locks directly.
- Lifecycle accepts native fs/promises operations and FileHandles. Clocks extend core Clock (`nowMs()`), IDs extend IdGenerator (`newId()`) with random().

### Changed

- Activation explicitly retains 15000ms timeout and 10000ms staleness through the shared lock; polling is now fixed at 10ms and timeout uses core wall-clock elapsed time.
- Shared ownership checks bind token and inode/device; release preserves failed critical-section errors.
- Native liveness treats only ESRCH as death; unknown probe failures never authorize stale-owner eviction.
- Archive-error specification now matches safe generic transport/body causes and redacted URL diagnostics.

## Unreleased

- Add the host-injected plugin lifecycle on `./lifecycle`: archive installation, activation and locks, bundled digests and seeding/retirement, trusted files, reference resolution and local ranking.
- Add typed Agent Plugins 1.0.0 manifest extension readers on `./manifest`, with a required namespace and optional host metadata translation. Inline transport fields cannot supply reviewed read metadata.
- Add explicit MCP provisioning ports and helpers. Federation stays in the host; this package has no dependency on `@jini-ai/mcp`.
- Add opt-in native effects (`./lifecycle/node`) and a yauzl adapter (`./lifecycle/yauzl`) with an optional peer, supplied by the host.
- Preserve existing exports and the package version. Tests and verification are deferred by owner directive.

- Integrate `./manifest`, `./lifecycle`, `./lifecycle/node` and `./lifecycle/yauzl` barrels and runtime metadata; add object structural validators to the root/manifest and an instrumentable node filesystem adapter.
- Preserve standard object-shaped manifest authors and legacy string authors; remove the malformed optional archive-entry union and module-namespace type.
- BREAKING (new lifecycle APIs): filesystem and file-handle ports, fetch ports, archive entries/readers, lifecycle error constructors and callbacks now accept required/optional objects. Callers of the unpublished extraction must update their adapters.
- BREAKING (new lifecycle APIs): optional lifecycle observers/translators, MCP pluginManifest, digest clock overrides and trusted-file query options belong in the second object. Legacy root validator signatures and all existing export names remain available.

- Restore ten real-ZIP lifecycle parity cases using the actual optional yauzl peer and a test-only yazl writer; retain injected-reader tests and add malformed-archive coverage.
- Redact credentials, query strings and fragments from archive failure diagnostics. Unparseable URLs use a fixed placeholder; transport messages/causes use safe text, body transport errors use `REQUEST_FAILED`, and HTTP reason phrases use standard status labels.
