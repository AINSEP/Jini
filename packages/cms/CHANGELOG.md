## 0.7.71

- Accept a file with main brand `M4A `, `M4B ` or `M4P ` declared as `video/mp4`, the general name of its container.

- Accept audio in an MP4 container as `audio/mp4`. A file is audio when its main brand is `M4A `, `M4B ` or `M4P `, or when it lists `M4A ` as a compatible brand and its track list has sound and no picture track. A video, and a file whose track list cannot be read, is still `video/mp4`, and a video declared as audio is still refused.

- Read every media and handler box of an MP4 track, so a repeated box cannot make a file with pictures count as audio.

- Settings routes: HTTP Kit and CMS now share one resume rule, error table, stream header set and protected-namespace check from `@jini-ai/core/settings`. HTTP Kit's live stream accepts `afterRevision`, sends `settings-resume`, treats an empty `Last-Event-ID` as no position, survives a brief poll failure, and takes an optional `writeFence`. CMS settings routes answer 503 while settings cannot start, and fixed sentences instead of an error's own text. Chat stores: every chat store now prepares messages the same way, through `@jini-ai/core/chat-storage`. The legacy SQLite store gains `createMessageEventAppender` for streamed replies, and the daemon's JSON and SQL conversation stores take the same preparation options as the chat stores. Stored schemas are unchanged and old rows still read. Markdown: chat and UI share one link rule from `@jini-ai/core/text` (UI still accepts `./` and `../`), and saved-memory previews open links in a new tab and keep table cells with backticked pipes whole. PDF and Word text: CMS and the file processor use the same PDF.js options and missing-package check. CMS reads Word files in the same worker, with the same size, time and memory limits, as the file processor. An app that bundles CMS must ship the `mammoth-text-worker.js` file beside the adapter. Spreadsheets: saving and exporting an XLSX file run the same checks as opening it. Validation rules over very large ranges are kept as ranges instead of being expanded cell by cell. Images: slide pictures, generated images and theme pictures take their type from the shared signature check, so GIF, WebP and AVIF are no longer labelled JPEG or PNG. Widgets: admin and CMS share the media editor rules from `@jini-ai/core/media-content-rules`. Agent harness: effort checks, model details and OpenCode setup share one cached model catalog. A run still continues when the catalog cannot be loaded.

- Remove an unused second parameter from the widget picker, media and MCP server list components.

## 0.7.70

- Allow callers to retain authored embed text alongside resolved media and plugins and on empty widgets. Keep fallback content on resolver errors.

- Continue and Retry keep working after a rerender of the same conversation. A failed Connect clears once a key is saved another way, and a key the provider refuses with 401 is said in plain words: the probe routes now answer `providerStatus`. A host with no API chat mode can set `byokRuntime.keySaved` so the API row reads "Key saved". The gap trailer may carry a note: `JINI GAP: <text>`.

- Connect vendor discovery to the execution and CMS model lists and omit declared non-chat outputs.

- Allow the first slug claim to carry the inserted term version and advance it atomically.

- Retain media with an unreadable tombstone date until the grace period can be verified. Keep the current credential and its displayed suffix when renaming a publishing peer.

- Add optional locale resolution, alternate links and translation storage.

- Accept an optional providerId query for execution credential status and removal. Return only public credential fields.

- Restore form drafts to the exact named control.

- Keep earlier answers when encoded form drafts exceed the browser cookie limit.

- Preserve leading blank lines in textarea defaults and form retries.

- Preserve complete emoji at form draft cutoffs.

- Add an optional Email tab for form notification rules, validate and preserve routing, and deliver answers to matching recipients. Enable hosts to create, find and separate reusable HTML blocks through the widgets library and page editors.

- Keep masked tool diagnostics and matching HTTP references, mark rejected calls as failed and signal store close failures. Bound interrupted reply recovery, show draft slugs as text and guard term and newsletter edits against stale versions.

- Count notification deliveries by literal submission prefix across database collations.

- Filter timing and observability reads by architecture and literal computer model prefix. Hosts can supply both filters to the observability page. Include launch details on crashes. Support strict oldest-first retention and recording every database query as opt-in settings. Carry trace parents over worker and child messages, including isolated SQLite reads. Explain comparison failures in plain language. Keep a separate local failure record in the default SQLite server preset and in installed Electron apps with full tracing off.

- Check recognized media headers and raster dimensions before upload, replacement and import.

- Support named crawler overrides and serialize robots directives one line at a time.

- Accept existing SQL post rows that predate the editorial publication date.

- Insert page metadata and host markup at actual document boundaries.

- Use actual document titles when applying page metadata.

- Apply featured-first ordering before paging published previews in memory and SQL.

- Use the post slug validator for empty assistant updates as well as creation and whitespace-only values.

- Add paginated post history, single-version reads, field comparisons and version-checked restore for stored documents, with optional routes and assistant registrations.

- Apply the CMS `posts-published-at.sql` migration before saving editorial publication dates on posts and imports. Existing posts can still be listed and saved before migration. Future dates use scheduled publishing.

- Allow a host to grant access to one generated binary in the current run for files_copy.

- Mark empty go-live passes idle so local traces retain only slow or failed idle passes.

- Serve metadata-free video copies through a replaceable FFmpeg adapter and report fallback to the host.

- Offer verified user attribution after a host upgrades its revision ledger.

- A definition can set `keepsSavedModel` to keep a saved model id while offering no free-text entry. It is reported by detection, the inventory and the daemon's agent list, and replaces a check on one agent's id. `validateRuntimeSelection` takes an optional `savedModelId`. With a live list, a newly chosen id that is not on it is refused and the saved one stays valid; the CMS selection write passes it.

- Allow term renames to set a taxonomy-scoped slug through the service, admin route and assistant. SQL hosts using slugs should add a nullable text column named `slug` to their terms table and a unique index named `terms_taxonomy_slug` on `(workspace_id, taxonomy_id, slug)` before accepting slug writes. Custom repositories should implement `listByTaxonomy` and enforce the same uniqueness on write.

- A v2 theme can declare `allowedVendorFolders` as an optional array of folder names. Hosts can read the list from the manifest without maintaining their own list for each theme.

- Separate duplicate usage checks from session cost accounting, keep dispatch eligibility explicit and treat HTML list tags as read-only.

- Retain verified user attribution in post and taxonomy revision history.

- Allow a host or conversion caller to select an available H.264 encoder.

- Keep native Word equations as editable LaTeX text in document imports, text extraction and media previews. Mark approximate conversions explicitly.

## 0.7.66

- The media cleanup pass looks rows up by content hash. `MediaRepoPort` gains two optional methods, `listBySha256` and `listPage`, so a store that caps its whole listing can still run cleanup. Repos that implement neither behave as before.

- `MediaRowCleanupDeps` (purge and upload rollback) accepts optional `referenceProbes`, so a host can keep files that are still used elsewhere.

- One failing file removal no longer ends the unlink pass. `runBlobGcUnlinkPass` and `runBlobGcCycle` now resolve with a `failed` list (hash, storage key, error text) instead of rejecting; failed journal entries stay for the next run. A host that caught the rejection reads `failed` instead.

- `uploadMedia` holds the content-hash lock until the media row is saved, so the cleanup pass cannot treat a fresh upload as unused.

- Updating a GitHub skill keeps the old folder when it differed from what was installed, outside the loaded skills, and returns its path as `previousCopy` (tool result and admin route).

- Adds the `skills_check_update` and `skills_update` assistant tools and the `GET`/`POST` `skills/:toolId/update` admin routes.

## 0.7.65

- Replacing an Agent Plugin with one from another publisher now shows who it changed from and to, at upload preview, install, update and activation. The publisher is the declared publisher id when both revisions declare one, otherwise the manifest `author`. It is a notice only: what is admitted is unchanged.

- `mammoth` and `unpdf` are now optional peers. Apps that use the Word or PDF text extractors (`@jini-ai/cms/media/plugins/document-text/mammoth` and `.../unpdf`) must add the matching package themselves; without it extraction fails with `extraction unavailable — install <package>`.

- Changing the media storage setting no longer hides files already stored: reads the selected provider cannot answer are looked for in local disk and in other providers that still have a saved connection. New writes go only to the selected provider, and nothing is copied.

- Clear embedded container tags from public MP4, MOV, M4V, and WebM video responses. Playback tracks and range offsets are preserved, and the stored original remains available to authorized editors.

- The newsletter resend-confirmation route now says why it sent nothing: `{ delivered: false, reason }` with `reason` one of `not_pending`, `no_contact` or `provider_refused` (plus the provider's `refusal` code when the host reports it).

- Show authored plugin fallback content only when the plugin cannot render.

- `@jini-ai/core/primitives` exports `exponentialBackoffMs`, used by the retry delays in these packages. Delays are unchanged.

- Clearing the max-tokens limit in model settings now saves `maxTokens: null`, which the execution-credential route accepts and passes to the host writer. Hosts must clear the stored limit on `null` and leave it alone only when the field is omitted.

## 0.7.64

- The admin "resend confirmation" route answers `delivered: false` when the subscriber has no directory contact, so nothing was sent. A change to the media storage setting (or its saved connection) now applies to the next media operation without a restart. Files already stored with the previous provider are not migrated.

## 0.7.62

- Faster module loading: the large `exports` maps now use wildcard patterns. The same subpaths resolve to the same files, and private modules stay unimportable. Tools that enumerate `exports` keys directly will now see patterns.

- Server log buffers take `redact`, `decode` and `maxMessageLength` and can be subscribed to; log files take `redact`; `readLogFileEntries` and `readStructuredLogRecord` are added. New: `createJsonConsoleLogger`, `createLocalIncidentReporter`, `createForwardingIncidentReporter`, `asyncRoute`, `addNullable`, `allowedOriginsFor`, `toAgentPluginToolId`, `confirmationChoiceInterrupt`, `createConfirmationDelivery`, `parseWhyCommentsDiff` and the lost-comment helpers. `extractPostPlainText` takes `maxChars` and `spacing`; `planMessageFork` takes `limits` and `buildForkSeed` a `sourceHref`. Defaults are unchanged.

## 0.7.59

- Creating or importing a newsletter subscription now says when the mail provider refused the confirmation message (`delivered: false` / `undelivered`, with the provider's error code).

- Tool search reads "isn't", "isn’t" and "isnt" as the same word, so catalogs no longer need both spellings.

## 0.7.58

- Saving a content type without changes no longer bumps its version.

- Allow file-backed Trash sources to omit the expiry on stored rows that should remain until explicitly removed. Rows with an expiry continue to use that deadline.

- `fs_write_files` no longer caps a batch at 50 files, 2 MiB per file or 10 MiB per call. Hosts can set `writeLimits`. Every batch still needs its approval card.

- Resending a newsletter confirmation now answers delivered false when the provider refused it or the subscription is not pending.

- Renaming a taxonomy term now locks its row first, so concurrent writes on Postgres cannot lose one.

- Tool search puts the right tool first for "why isnt my site updating when i publish", "turn off the comments plugin" and "turn off comments on the site".

- Trashing or restoring a post, media item or redirect that is already in that state no longer announces the change a second time.

- Keep the current version when a redirect or media metadata patch leaves the saved fields unchanged.

## 0.7.55

- Scope discovered page tools to the live attachment for the run. HTML-backed page reads point to the saved source reader, and unavailable tool results tell clients to discard the old ID and obtain a result from the current run.

## 0.7.54

- Publishing a video whose captions file cannot be used on the destination now publishes it without the captions setting and reports that, instead of leaving a setting that shows nothing. Caption tracks are sent before the videos that name them.

- The `redirects_update` tool accepts `expectedVersion`, so it can refuse to overwrite a rule edited since it was read. A stale version returns the shared `VERSION_CONFLICT` code.

## 0.7.51

- Resetting one theme file now returns a content hash for the restored text, in the same `hash` field as reading and saving, so a following save can check the right version.

- Keep changes made by a template preview renderer out of the saved post, including its nested body and extension data.

- Recommend jsdom 27 or later, because earlier versions bring in parse5 7 (GHSA-wp8c-jm64-5g84).

- Look up one error by its id. The answer says whether it was found, removed by the age or size limit, or unknown, and carries the steps of its trace and the evidence saved with it. The page has a "Find by id" tab under Errors, and the assistant has `observability_read_error`, which adds related server log lines when `serverLogs` is given. Server logs can be narrowed by `errorId`, `runId` and `traceId`; the console tee's new `correlate` option puts those ids on each line.

- The observability page keeps a filter's select and choices when it goes back to "All", offers every job state, and narrows AI runs by result (`outcome` on `AiRunsQuery`). Server logs honour the end of the time range (`untilIso`), and an opened error shows its log lines, or those logged around the same time, labelled as such.

- The browser measurement ingress and the timing routes are marked deprecated in favour of `@jini-ai/observability/routes`. Their behaviour is unchanged.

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

- Report when an enabled plugin could not start, with its reason and error code when available.

- Keep body-only previews from changing the saved post object held by the host.

- Add `@jini-ai/core/text/escape`, a dependency-free entry for `escapeHtml`, `escapeXml` and `escapeRegExp`, and use it in the CMS render modules. Importing them no longer loads the whole `@jini-ai/core/text` barrel, which matters to hosts that render themes in short-lived workers.

- Use the taxonomy permission outcome for merge planning, await Postgres pool shutdown, and describe cancelled MCP requests in plain language.

- A protected settings change that is not applied now says why. Previously an ended run, an expired card, or a plugin or chat selection that changed while the card was open was reported as "The user cancelled"; only a real decline is now.

- A routine reconnect of the settings change feed no longer re-reads every setting. The server now says whether it replays from the page's position, and gives a new page a position to resume from. With an older server, or when the position cannot be replayed, the page reloads as before.

- Share disk space checks between database backups, snapshots, and media writes. Recognize filesystem quota and SQLite storage exhaustion without exposing driver messages.

- Honor cancellation during post preview and archive verification without leaving partial archive changes.

- Preview byline and cover-only edits through the pending form and validate them with the same rules as save.

## 0.7.50

- The navigation tool registrations now load the tool principal kind from `@jini-ai/core/registration-kit` instead of the core package root.

- The page document stores no longer load post code to attribute their events. The actor helper now lives in the CMS core.

- The page and post editors no longer offer a public "view" link for a draft or a not-yet-due scheduled entry, which answered 404.

- Guard redirect and media changes with the loaded version. If someone else saves first, keep the draft and show a conflict.

- Translate post save conflicts, slug refusals, preview prompts, and draft discard failures. Disable the conflict overwrite button while its save is pending.

- The menu editor no longer builds trees deeper than the server saves: drags and "+ child" stop at the nesting limit (5 by default, `maxDepth` on `useMenuEditor` when the server's limit differs). Menu items can now be moved under another item, or to the top level, from the keyboard. An empty `children` list no longer counts as a level in the menu depth check.

- An install is refused with `IDENTITY_UNVERIFIABLE` (and retried first) when an installed plugin cannot be read, instead of leaving it out of the duplicate-id check. Uninstall, superseded-revision pruning and update recovery now take the workspace identity lock before the plugin lock, so they cannot change packages while an install is checking them.

- A post editor conflict choice that fails ("Save anyway" or "Load latest") now says so beside the notice, with the error's own message, and keeps the conflict and the draft.

- Finding the posts that mention a media file works on Postgres: the JSON columns are compared as text.

- The post template preview now renders an unsaved byline and featured image when the request body carries `author`, `showAuthor` or `featuredMediaId`. `PostPreview` takes an optional `pendingFields` prop that posts them with the body; a host passes it, counts those fields in `contentDirty` and resubmits the form when they change.

- A provider settings save made from an out-of-date card is now refused instead of merged. The card carries a `revision` of its saved public values; a save that sends it back gets 409 `PROVIDER_SETTINGS_CONFLICT` when they changed, and the form keeps your entries and shows the latest values. A save without `revision` works as before. Hosts with their own `PluginsPort` adapter need to forward `revision`; a save rule that can lock its store can compare `expectedRevision` again inside the write. A field saved as empty now reopens empty instead of showing its default.

- Carry attribution from trusted write channels into post and taxonomy history, member removal, and content events. Older writes with no attribution stay unknown.

- Check a settings group reset against the same keys the reset clears. `@jini-ai/core/settings` exports `listNamespaceResetKeys`, and a reset at a scope a dedicated setting does not have is no longer refused.

## 0.7.49

- The warning about an unknown embed type in a page now names the type when it is a short, plain lowercase word. Any other text is left out of the log.

- Reject supplied HTML when creating through the document-only post or page service.

- Set or clear a video's WebVTT caption asset, language, and label from the media details dialog.

- Return focus to the Embed button when the menu closes after an outside press.

- Allow another field to receive focus when clicking it dismisses the Embed menu.

- Use page wording when a page cannot be moved to Trash.

- Let a draft page's automatic address follow its title until the address is edited or the page is first published.

- The permanent-delete confirmation card no longer says twice that the delete cannot be undone. The warning line says it; the description now only asks the person to review the items.

- Include video caption tracks when publishing their videos.

- Read legacy and nested API refusals consistently and preserve incident references from either format.

- Reserve the canonical host’s admin paths as redirect destinations across schemes and ports.

- Show the old and new publisher when a site plugin replacement declares a different publisher, including at preview, install, and activation.

## 0.7.48

- Tag new pagination cursors for the list that issued them and reject cursors tagged for another list. Existing untagged cursors can still resume pagination during an upgrade.

- Plainer admin screens. The authentication intro and provider tabs say what signing in looks like today instead of developer notes. The form editor's provider and spam-protection notes are plain, translated and spaced. The own-key form no longer shows a red error before a key has been entered. Cookie consent lists a repeated finding once, with each file it was found in. A form submission shows the answers first and keeps its schema hash under "Technical details".

- Store the same markup that was checked.

- Apply a content type lifecycle transition only while its expected version still matches.

- Revalidate a taxonomy merge target during the merge and protect it against concurrent merges.

- Return a content hash when reading or saving a theme file. Hosts can supply the file reader on save to reject changes to a newer or removed file. The theme file editor keeps conflicting drafts until the editor chooses to reload.

- The editor's Embed menu now closes on Escape and on a click outside it.

- Preserve leading newlines in preformatted form markup across reads and saves.

- PDF reading no longer fails when one process also reads PDFs with `pdfjs-dist` (as the `@jini-ai/office` PDF adapter does). When `pdfjs-dist` is installed, the readers built on unpdf use it instead of unpdf's bundled copy. It is a new optional peer dependency. Rendering a page works with either engine. A host that passes unpdf's own canvas factory to that `pdfjs-dist` should leave it out, since the newer renderer asks it for a method it does not have.

- Update HTML parsing and serialization to parse5 8.1.1.

- Use the planned destination version when identifying a content publish command.

- Use the stored menu markup as the sync baseline so normalization does not report a destination edit.

- Allow a bundle to create previously published content again after permanent deletion.

- Report a conflict when a destination version has changed since an ordinary content update was planned.

- Base a published form's sync record on the final stored definition, including its updated status.

- Purging a user now removes the frozen permission snapshot policies that belonged to that user's API keys. The Members screen can load members past the first page with "Load more". Finishing a newsletter send no longer overwrites a pause, and deprecating, reactivating or tombstoning a content type now reports a version conflict when another edit committed first.

- The recent entries widget settings now match what the page shows: the default layout is named "List", Sort and Columns appear only when they have an effect, and a cleared "Max items" no longer blocks saving.

- A failed save in the media providers tabs (`@jini-ai/ui` and `@jini-ai/admin`) now shows the reason after the label, and so does a failed load, scan or save in the project locations tab. Saving settings for a media provider that has no stored key is still refused, and the message now names the provider and says it needs a key.

- The warning for an unknown embed type now carries one `[widgets]` label on the default console logger instead of two. A host that passes its own `report` receives the message without the label.

- The Observability screen is now split by kind of work: Overview, Pages, Server requests, Database, AI, Outside services, Background jobs, and Errors and crashes. The timing tabs appear when the host passes `readSpeed`; they show count, failures, percentiles and the slowest run, each example can be opened into its steps, and time window, app version and chip filters apply across tabs. Errors and crashes lists how each launch ended. New server routes serve these reads. Hosts: `readSpeed` is a `TracePort`. A Clear button appears only when it has `clearTrace`; the clear route needs `system.write` and `clearTimings`. Use `hiddenTabs` to leave tabs out and `extraTabs` to add your own at any position. Queries now sits under Database, tool gaps under AI, recent errors under Errors and crashes, and the providers note under Overview; old `?tab=` links still open the right tab.

- Taxonomy tools now tell the assistant why a change was refused (for example a term that was not found) instead of reporting an internal error. A term merge is refused when the target is not a live term of the same taxonomy. `buildMergeTermHooks` accepts an optional `transaction` so the merge's writes commit or roll back together; pass the taxonomy repository's `transaction` to turn this on.

- Theme file saves with an expected hash require version checking. The editor sends a precondition when the host advertises support and can still save on hosts without version checking.

- - A failed pause or delete on the webhooks tab now shows above the list instead of replacing the whole tab.
  - The delivery log no longer says it lists every attempt; it shows the most recent ones.
  - A Media widget item with no caption of its own now renders the library caption, as the editor's placeholder shows.

- The widget region tools (`widgets_get_region`, `widgets_bind_region`, `widgets_set_region_placements`) accept a widget area's id as well as its region key. Binding with an existing area's id returns that area instead of creating a second one. Publishing a form now passes the version it compared to the form write service, so an edit made while the publish runs is reported as a conflict and kept. `contributeFormPublish` calls the host's `updateFormDefinition` and `setFormDefinitionStatus` with a second argument, `{ expectedVersion }`. Hosts must pass it on to the write service's options to get the check. `setFormDefinitionStatus` accepts `expectedVersion`.

## 0.7.47

- A media file is no longer left half written when a write fails, for example on a full disk, and replacing a file can no longer destroy the old one. Backups skip the temporary files used while writing.

- Deleting an external MCP server can now take effect without a restart: pass the optional `notifyRosterChanged` to `externalMcpDeleteRoute`. The delete response's `restartRequired` is `false` when that succeeds, so its type is now `boolean`.

- When an unexpected server error stops a post from loading or saving, or a page from saving, the line now ends with the server's own text and code.

- Agent detection now passes each model's `identityKind` and `resolvedId` to the admin, so the model picker lists an alias and the model it resolves to as one entry.

- Trash can keep its registry in JSON files an app already has (`@jini-ai/cms/trash/adapters/file-registry`), read in place with no migration. The host passes `withFileLock` and `writeJsonFileAtomicAsync` from `@jini-ai/platform/fs` as `io`. Retention can be `"forever"`, so entries stay until someone deletes them permanently; the list tool then reports no removal date, and the admin trash screens show "Kept until deleted". `daysRemaining`, `trashDaysRemaining` and the trash page's `retentionDays` can now be `null`.

- A failed durable form notification now records why: the mailer's error is logged and carried as `cause`, and a rate-limit or unconfigured-mail code reaches the delivery record. The recipient address and secrets are redacted from the logged error, on the direct path too.

- Saving a media file on a full disk now answers 507 `MEDIA_STORAGE_FULL` with the needed and free space, not a general server error.

- Opening the local media store now removes the temporary files a crash left behind, once they are more than 24 hours old.

- Media where-used no longer loads every post when the post repository offers the new optional `listMentioning` reader. The SQL post repository implements it; other repositories behave as before.

- Members can be created and re-enabled: admin routes `memberCreateRoute` and `memberEnableRoute`, the `enableMember` write, and the `members_enable` agent tool.

- Saving HTML to a document-format page now converts it and stores the HTML in one transaction, so a failure can no longer leave a skeleton page behind. The route's `defaultPageSkeleton` dependency is no longer read.

- A refused publish now shows the other server's error id when it has the `ERR-XXXX-XXXX-XXXX-XXXX` form.

- When the other site refuses a publish, the screen now says why (for example that its disk is full) instead of only that the request could not be completed.

- The post and page title limit is now a host option (`maxTitleLength` on the post tool host and on `createPostAgentToolCatalog`; 200 when omitted). The update tool's schema no longer declares a maximum, so an unchanged over-long title can still be saved, and the server's refusal names the limit. A duplicated entry's generated title is shortened to fit the limit.

- A media file that was left incomplete is now repaired when the same file is uploaded or published again.

- Hosts without a "Soon" plugin lock no longer need to supply one. `findSoonAgentPlugin` and `soonCatalog` (site import) and `isError.notReady` (agent plugin set-enabled) are optional and deprecated. Hosts that pass them behave as before.

- A widget's "where used" list now gives each source its own kind (`region`, `embed` or `field`) and, where the source can be read, its title, entry kind and slug. The widget editor shows the title with a link to the source instead of a bare id. Route hosts can pass `postRepo` to name posts and pages.

## 0.7.46

- The `config-rejected` collection warning carries `detail`, the parser's own reason, so a host's log says which setting was wrong.

- Saving an MCP connection with a list where a string belongs (`command`, `args`, `allowedToolNames`, `writeAllowedToolNames`) now answers 400. It used to clear the stored value and answer 200.

- A plugin update that changes its MCP server address or sign-in mode now reaches sites where nobody has edited or signed in to that connection. Saving a menu without `expectedVersion` answers 400 naming the field, instead of a "modified concurrently" 409. Creating a post or page with an HTML body answers 400 naming the call that stores it, instead of 201 with an empty body.

- When an assistant uses a post or page id that does not exist, the error now says to look the id up with `content_post_list`.

## 0.7.45

- Tool descriptions for `media_convert_video`, `publish_content_publish` and `source_control_execute_commit` no longer say the call waits for approval. The host decides that, so the text is now true with or without an approval card. `@jini-ai/core` documents what each `approval.confirmation` value means for hosts.

- Restore facts that tool descriptions had lost: which tools accept a chat attachmentRef, that a missing observation is not evidence of absence, the failed-commit result shape, and how permanent deletion from Trash works.

- Accept and read UTF-16 text files that start with a byte order mark, such as tab-separated CSV exports from spreadsheet apps and ad platforms. `detectUnicodeEncoding` in `@jini-ai/core/text` names the encoding.

## 0.7.29

- Add an optional `mode: "full" | "structure-only"` body field to the theme duplicate route. `structure-only` asks the host's duplication service to copy templates and structure without stylesheets or style tokens; an unknown mode is refused with `mode must be 'full' or 'structure-only'`.

## 0.7.24

- The detect-agents route accepts an optional `pendingAgentIds` on its snapshot. Each row's `discoveryPending` is then that agent's own state, so chat no longer waits for the slowest CLI. The field name and type are unchanged.

## 0.7.20

- Forward `defaultReasoning` in agent and model projections.

## 0.7.19

- Return actionable slug errors and limit duplicate embed warnings.

- Document the Kysely install required by the opt-in SQL adapters.
- CMS installs `dompurify` and `@cfworker/json-schema`. Server-side media operations that need a DOM use the opt-in `jsdom` peer.

## 0.7.6

### Changes

- Standardize safe error responses across admin routes, including provider, plugin, and database operations.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, the extraction from the CMS host into Jini and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Expand reusable content, media, SEO, taxonomy, import, restore, and route services with explicit host ports and mutation actors.
- Preserve unchanged outcomes under baseline guards, compare versions when updating media, and retain complete taxonomy rows on rename.
- Apply SEO patches transactionally, enforce redirect restore limits, and publish complete default export conditions.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2

## 0.7.1

### Patch Changes

- 873f10c: `@jini-ai/cms/forms/sql` exports `createFormsTables({ kernel, tables })`, which idempotently creates the forms definition and submission tables and their indexes on a host-passed kernel (SQLite or Postgres), with the `FormsTablesKernel` and `FormsTablesDialect` port types. Any `@jini-ai/db` storage kernel satisfies the port. Derived index and constraint names longer than Postgres' 63 bytes are shortened with a hash, so none is silently skipped.
- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1

## 0.7.0

### Minor Changes

- 3a9fcc6: Breaking: `@jini-ai/cms` no longer exports `./consent`, `./consent/html`, `./consent/node` or `./consent/express`. The legacy consent HTML rewriting they carried is retired; consent now lives in `@jini-ai/cookie-consent` (`./render`, `./server`, `./node`, `./client`, `./plugins`), where pages declare their scripts instead of having HTML classified and rewritten.
- 66bf2d2: Expose the universal change-set revert executor, inverse registry, and in-memory repository through `@jini-ai/cms/core/commands`.

### Patch Changes

- 699b478: Expose six type-only contract areas in core and retain existing type exports. Reconcile card contracts with the complete UI presentation shapes so hosts can wire package objects without cross-package type imports.
- Updated dependencies [8fe045b]
- Updated dependencies [c393010]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [2364f89]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0
  - @jini-ai/platform@0.7.0
  - @jini-ai/db@0.7.0
  - @jini-ai/http-kit@0.7.0

## 0.6.22

- Exports `mediaReplacementMetadata` and `mediaFileReplacementRecord`; confirmed media overwrite replaces the bytes atomically and the write-once guard stays strict otherwise.
- Forms: notification retries with a terminal status, paged attachment purge and cleanup, early request admission limits, invalid imports keep their classification, submission JSON helpers and IP retention.

## 0.6.19

- Redact comment/form handler diagnostics, background form exceptions and unsuccessful mail-result messages before logging; keep form diagnostics universal and safe for recovery.
- Menu tool schemas now state the `rel` policy: the allowed link-type tokens, that other tokens are dropped, and that new-tab links always get `noopener noreferrer`.

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.15

### Minor Changes

- Classify the plugin export template URL restriction as a breaking pre-1.0 change. The original patch changeset was consumed in 0.6.13 by f8056e2cb; this release records the required compatibility boundary. Templates must use a whole quoted `{{host.<link>}}` or `{{host.assets.<asset>}}` slot in `href`, `src`, and `action`. Literal paths, fragments, external URLs, and URL concatenation are refused and retain the authored embed fallback. Host links are flattened into `host`, not nested under `host.hostLinks`.

- Add opt-in plugin source suffix exclusions and test-file inclusion. Explicit allow-paths and their ancestors now override name exclusions, while excluded descendants and suffix exclusions still skip. Default packing stays unchanged when the new options and conflicting allow/name rules are absent.

  Export ResponseLimitExceededError with limitBytes from platform/fetch-with-timeout and the platform root. Guarded response-text overflow throws this RangeError subclass; invalid caps keep plain RangeError and existing truncation behavior is preserved.

  Accept jsdom 26 and 27 as optional CMS peers alongside 25; media uses DOM APIs shared across these versions.

## 0.6.13

### Patch Changes

- 3feabff: Refuse literal URLs in plugin export templates. URL attributes require a complete hostLinks or assets slot so refused embeds retain their authored fallback HTML.
- fddd084: Allow consent-enabled static HTML exports with native reopening controls and denied visitor defaults. Keep reopened preferences at the banner position and show dynamic-code help through the shared info-tip.
- 5634614: Add vendor-neutral email sender contracts, source discovery and template preparation to the mail
  surface, with a universal `@jini-ai/platform/mail/senders` entry. Add the Forms sender to
  `@jini-ai/cms/forms/email-sender`, deriving tokens from stable field IDs, resolving authorized submissions and
  permitted recipients, and configuring sender-owned email actions through an injected guarded writer.
  Delivery planning and production readiness remain host responsibilities.
  The dedicated sender entry requires the optional platform peer at ^0.6.15; the existing Forms
  entry continues to load without platform installed.
- 0728914: Engine guard clean-up (`pnpm guard` 106 -> 0): layer, subpath-isolation and module-state findings fixed by moving
  shared contracts to their owners instead of reaching across domains. Additive public API: `@jini-ai/core/filesystem`
  (guarded-reader contracts), `useFetchQueryScope` from `@jini-ai/ui` fetch-query (per-provider query scope),
  `@jini-ai/chat/react` re-exports of the accepted-input, run-state and agent-plugin chat-state helpers. The Claude
  filesystem probe cache in `@jini-ai/agent-runtime` is instance-owned. No behaviour change intended; host-facing
  breaks are listed in `owner-store-to-server` and `guard-host-ports`.
- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [5634614]
- Updated dependencies [0728914]
- Updated dependencies [26bd2d2]
- Updated dependencies [6ecbdb2]
- Updated dependencies [c14aeb4]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13
  - @jini-ai/platform@0.6.13

## 0.6.12

### Patch Changes

- consent: SEO metadata (canonical, alternate, meta tags, JSON-LD) is never consent-gated while third-party fetching rels stay gated; optional per-site `'unsafe-eval'` exception; new `reopen` option (`'corner'` default, or `'link'` to reopen the one-and-done banner from a host link instead of the corner button).
  - @jini-ai/core@0.6.12

## 0.6.11

### Patch Changes

- 8fe4cb0: consent: unlabelled inline/local scripts, UI handlers, local media and noscript run before consent and after rejection; external and explicitly labelled resources stay gated, enforced by a grant-aware `script-src` and `object-src 'none'`. All `US`/`US-*` regions use opt-out in auto mode.
- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11

## 0.6.10

### Patch Changes

- 0ca4d2a: consent banner buttons save again
- b2f0fa8: Make consent banners compact by default, with equal Reject/Accept buttons, one native Do Not Sell or Share button, and rounded mobile sheets. Widen safe owner CSS to support 12px typography, bounded spacing and control sizes, rgba shadows, and banner-scoped width media queries while preserving required controls and action parity.
- ea8d883: Flatten JPEG transparency onto white and retain the stored image transform when the social share transform has not registered yet.
- 9098d22: Run the moved routing contract suites with Vitest and preserve the original routing rationale alongside the extracted implementation.
- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10

## 0.5.14 — 2026-10-22

- 2026-10-22: Redirect matching and list fixes, numbered listing pages, post dates in the site time zone, comments honeypot fix, coverage.

- `./consent/express`: new `readRequestConsentChoices({ ports, request }, { cookieName })` returns the categories a request's visitor allows (receipt, region and Sec-GPC, same rules as the page gate) for server-side decisions; disabled consent grants all, failures deny and never throw.

## 0.5.13 — 2026-10-16

- SEO: the X card falls back to the Open Graph override before the page default (391560e8); resolved meta flags an entry's own share-image override (c79abea8) and says where the resolved share image came from (746457d9).
- Site directories: best-effort directory fsync so Windows site creation no longer fails with EPERM (87720117).
- Widget config rejections name the failing fields and the expected config keys (eecbd5c8).

## 0.5.12 — 2026-10-14

- Express 5 accepted: the optional `express` peer is now `^4.21.0 || ^5.0.0` (1442d875), so an Express 5 host no longer hits ERESOLVE.

## 0.5.11 — 2026-10-13

- `./forms`: URL fields accept bare domains (optional port, path and query), `http(s)://` URLs and `@handle`s, and store the value as typed (no forced `https://`). Whitespace, dotless hosts and other schemes are still rejected (`invalid_url`).
- `./forms`: the `url` registry kind renders as `type="text"` with new `attributes` (`inputmode="url"`, `autocomplete="url"`, `spellcheck="false"`, `autocapitalize="off"`), so the browser no longer blocks scheme-less input. Stored HTML-mode forms with a legacy `<input type="url">` are upgraded when the row is read.
- Runtime error text no longer carries spec IDs: widget and redirect messages drop their `(REQ-*)` suffixes. Hosts asserting the old redirect text (for example `(REQ-22)`) must update their expectations.

## 0.5.10 — 2026-10-13

- `./entries`: `InMemoryEntryRepo.hardDelete({ workspaceId, id })` removes one workspace-scoped entry and its revisions (memory-only purge seam, not part of the port).
- `./forms`: `InMemoryFormSubmissionRepo.listAllForDefinition({ workspaceId, formDefinitionId })` lists a form's submissions, trashed ones included, so a host can drop their Trash rows before the purge cascade (memory-only, not part of the port).

## 0.5.9 — 2026-10-13

- `./widgets`: write, embed and region services take an optional `entryLocks` dependency, threaded into every `withEntryLock` call. New `getEntryLockState({ owner })` returns one lock state per store object, so a host that rebuilds dependency bags per request still shares one queue per store. Omitting `entryLocks` keeps the previous module-wide state.

## 0.5.8 — 2026-10-13

- New `./navigation/node` subpath: re-exports the full `./navigation` API with parse5 menu-HTML normalization bound into `createMenu`, `updateMenuTree`, `mergeMenuHtml` and `buildMenusRegistrations`. Node hosts writing HTML-mode menus should import those from `./navigation/node`.
- `./navigation` no longer loads the optional peer `parse5`, so it is universal again. Every name is still exported; an HTML-mode write through it needs an injected `normalizeMenuHtml` (`normalizeHtml` for `mergeMenuHtml`) and otherwise fails before saving. Item-only writes are unchanged.
- `./seo` no longer reaches the media transform module for rendition MIME types; `TransformFormat` and `mimeForTransformFormat` remain exported from the media entries.

## 0.5.7 — 2026-10-12

- New render-only leaf subpaths: `./forms/html-render`, `./forms/submission-attempts`, `./widgets/page-embed-types`, `./widgets/html/html-embeds`, `./widgets/html/gallery-render`, `./navigation/types`, `./navigation/dropdown` and `./media/slug` (the media slug rule, still re-exported from `./media`). Existing barrels are unchanged.

## 0.5.4 — 2026-10-08

- Ships `dist/forms/**`: 0.5.3's `files` negation `!forms/**` also stripped `dist/forms`, so `@jini-ai/cms/forms` (and `/html`, `/sql`, `/express`) failed to resolve. The negation is removed: `files` already ships only `dist`, and the nested `forms/` package is never packed.

## 0.5.3 — 2026-10-08

- `./widgets*`: Add isolated widgets, import-free markers, HTML embeds, resolver ports and StorageKernel region-binding SQL entries; preserve stored formats, permission gates and rendering contracts.
- Fold forms into ./forms with isolated HTML, SQL and Express adapters and host-supplied authoring, validation, attempts and dispatch ports.
- Add isolated comments, SQL and Express entries with injected settings, rate limits, table names and IP salt; preserve ingress, moderation and audit contracts.
- Add isolated redirects, SQL, SPA, host-config and Express entries with required verified-origin/path-policy ports and explicit adapter refusal reporting.
- Add isolated universal SEO and browser DOM head entries, host settings/post/media/routing/liveness ports, and per-instance sitemap hooks/cache; retain output and write contracts.
- Move generic settings to `@jini-ai/core/settings` and the Express adapter to `@jini-ai/core/settings/express`; retain both former CMS subpaths as identity-preserving compatibility re-exports for one release.

- Move filesystem, sharp and ffmpeg media adapters to `@jini-ai/cms/media/node`; share `TransactionalRepoPort` through core while retaining the taxonomy type export; rename the settings HTTP entry to `@jini-ai/cms/settings/express`.

## 0.5.2 — 2026-10-06

- Video previews (`@jini-ai/cms/media`): `planVideoFrames` / `planVideoContactSheets` / `getVideoFrameEdge` / `parseVideoProbe` plus the `VideoFrameExtractor` port and an ffmpeg adapter (`createFfmpegVideoFrameExtractor`, `findVideoBinaries`, `runLowPriorityVideoProcess`). Default 16 frames, up to 64 (frames past 16 shrink to bound image tokens), `every`/`start` spacing, explicit `at` times, or up to 4 contact sheets of ≤16 tiles with a timestamp map.
- Bounded by design: ≤64 MiB input, ≤512 KiB per frame, ≤2 MiB per sheet, ≤8 MiB total; ffmpeg runs `nice -n 19`, `-threads 1`, ≤8 source decoders per process in serial batches, one extraction at a time, 60 s shared deadline. Uses `-fps_mode passthrough` (ffmpeg ≥ 5.1; `-vsync` is gone in ffmpeg 9).

# Changelog

## 0.5.1 — 2026-10-06

- Navigation: the `menus_update_menu_tree` schema declares the `entryType`/`lastKnownHref` hints on entry targets, and `updateMenuTree` carries a stored hint forward when the same item still targets the same entry and the submitted target omits it, so echoing a read no longer marks the menu changed.

## 0.5.0 — 2026-10-05

### BREAKING

- Entries: an entry's envelope owner comes from its content type, not the caller. `createEntry`/`updateEntry`/`importEntry` drop `input.owner` (a stray runtime value is ignored) and validate under `contentType.owner`; `ContentTypeRecord`/`OwningContentType` gain an optional `owner` (absent = `"site"`, so existing types are byte-identical) and `registerContentType` accepts one. Callers that passed `owner` register the type with its owner instead.
- Entries, BREAKING for `EntryRepoPort` adapters: `save` takes `{ expectedVersion }` and must compare it atomically with the write inside the transaction (`VersionConflictError` thrown there becomes the Result's `{ ok: false }`). `expectedVersion: null` means "the id must be free" (live, trashed or another workspace); an import-as-create passes it, so two concurrent creates of one id no longer both land. New exports `EntrySaveOptions`, `entryVersionConflictError`; `InMemoryEntryRepo` implements both.
- Navigation, BREAKING for `MenuRepoPort` adapters: `save` takes `{ expectedVersion }` and compares it atomically with the write; `updateMenuTree` and both `assignLocation` saves pass it. New exports `MenuSaveOptions`, `menuVersionConflictError`; `InMemoryMenuRepo` implements it (a trashed or missing row is "found none").

### Changed

- Content types: tombstoning tears down a type's indexes after the status save commits, not before, so a failed save no longer leaves a still-deprecated type with its indexes gone.
- Entries: `updateEntry`, `publishEntry`/`unpublishEntry` and an import-as-update again refuse an `expectedVersion` that differs from the version they read (`VersionConflictError`), in addition to the save's compare-and-set. The compare-and-set alone let a record built from an older read overwrite a writer that landed the claimed version after that read.
- Navigation: `updateMenuTree` restores the same read check. New `MenuVersionConflictError` (a `MenuConflictError` subclass) is what `menuVersionConflictError` and that check throw, so a host can tell a lost version check from a slug conflict.
- Navigation, BREAKING for `MenuRepoPort` adapters: the port gains `transaction({ fn })`, and `assignLocation` runs both menu saves, the binding upsert and its outbox events inside it, so a conflict on the second save no longer leaves the displaced menu changed. `InMemoryMenuRepo.transaction` just runs `fn` (no rollback).
- Navigation: `MenuSaveOptions.expectedVersion` accepts `null` — insert only when no row (live, trashed, any workspace) holds the id — for a host's id-preserving import-as-create; the loser gets `menu '<id>' already exists (expected no menu, found version <n>)`.

## 0.4.2 — 2026-10-04

- Media: optional `BlobStorePort.sizeOf` reports original blob bytes (filesystem store memoizes `stat`); `MediaRecord.createdBy` is stamped at creation and write-once.
- Navigation: entry targets carry optional `lastKnownHref` and `entryType` hints.
- Taxonomy: `unassignTerms` returns the removed ids. Trash: a no-op trash/restore does not notify again.
- Internal `@jini-ai/*` dependencies are caret ranges (`workspace:^`) instead of exact pins, so a host on a newer patch resolves a single copy without an override.

## Unreleased — Trash host adoption

- Preserve `adapter-unavailable` for absent domains before checking entity policy; selected purge
  still checks resolved-row authorization first. Added regression coverage for both manual and
  retention purge outcomes.
- Restore shared rationale for atomic marker/index changes, keyset pagination, retention promises,
  restore races, leases and follow-up no-ops. Move the cursor wire/Unicode/malformed-input suite
  into `src/trash/__tests__/cursor.test.ts`. Move the nine in-memory repository contract cases
  and nine pure sweep decision cases alongside their shared implementations; native timer and
  SQL/dialect integration coverage remains with the host adapters.

## 0.4.0 — 2026-10-02

### BREAKING

- Remove the unused `@jini-ai/cms/server` placeholder subpath and its `CMS_SERVER_LAYER` marker; concrete Node adapters remain in domain-specific entries and identity wiring belongs to `@jini-ai/user-management/server`.
- Identity tools moved to user-management/server; analytics moved to the analytics package and trash to cms/trash. Settings use a principal lookup port, generic tool/HTTP/clock types come from core, and the nonexistent ./widgets entry was removed.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## 0.7.44

- Queue document reads past the two-at-a-time limit instead of failing them; a waiting read ends as soon as its signal aborts.

- Show redacted validation reasons on blocked publish rows and carry typed permission refusals across tool execution.

  A permission refusal whose class is listed only under `blocked` shows the generic blocked message.

- Publish `@jini-ai/core/tool-description` and `@jini-ai/core/tool-arguments`. The cms tool registrations import these leaves instead of the core root.

- Give publishing destination failures actionable, redacted copy and preserve incident references on peer push routes.

- Raw routes that answer their own 5xx after the failure was recorded now reach the client unchanged, with one incident record instead of two. New export: `markOwnedRouteAnswer`.

- Restore search keywords and example requests dropped from tool metadata.

- site_describe_capabilities no longer says its entries are filtered to the caller, and the plugin draft create and write tools name the manifest capabilities and contributes keys each registration needs.

- `./media`: `blobStoreFromObjectStore({ store })` — `BlobStorePort` as a view over `@jini-ai/core/object-store`, keys unchanged (`computeBlobStorageKey`), `putIfAbsent` → atomic `ifAbsent`, absent `get` throws `blob '<key>' was not found`.

### Compile repairs

- Align settings HTTP adapters and value-write tool errors with current named kernel/domain arguments; import the canonical taxonomy ID generator type.
- Correct feed callback/mock typing, authorization fixtures, taxonomy delete arguments, workspace update dependencies, and awaited index-identity assertions without removing tests.

### Breaking architecture boundaries

- Move identity registrations to `@jini-ai/user-management/server`; remove the user-management dependency.
- Move generic registration helpers and tool catalog types to `@jini-ai/core`; remove domain type aliases and local primitive/Result/HTTP declarations. Use core primitives and named helper calls.
- Replace the settings identity repository dependency with a host-owned findActiveById lookup that a raw identity repository cannot satisfy structurally.
- Require explicitly bound transactions for term rename and workspace deletion.
- Add `./trash`, moved with its tests from platform. Retention is an option defaulting to 60 days; eager RangeError validation and sweeper bounds are retained. ID allocation uses the kernel `IdGenerator.newId()` port.
- Remove the unimplemented `./widgets` export and its metadata entry.

- Add `@jini-ai/cms/http/settings`: move the eight settings routes, contracts, CMS
  adapters and resumable change feed with their behavior suites from HTTP kit.
  `express` and `@jini-ai/http-kit` are optional peers used only by HTTP entries.
- Restore `401 UNAUTHENTICATED` when readiness or principal resolution fails.
- Isolate throwing diagnostics and individual cleanup failures so subscriptions retry
  safely and cancellation/end still run. Regression tests written, not run.

- Remove specification identifiers from runtime refusal messages while preserving the guard, error class and explanatory text; retain rationale references in comments.

- Add forms validation, audited definition writes, bounded submissions and notification services in the separate nested `@jini-ai/cms-forms` workspace package.
- Add `./media/import` URL and binary validation with required MIME/size policy and injected HTTP, sniffer and outbound guard ports.

### CMS integration

- The universal `./core/tools` entry now owns CMS permission helpers. Named input, catalog, schema-rejection and registration helpers are exported directly by the kernel.
- Complete the `./media/import` barrel and runtime metadata, with caller-supplied HTTP, binary validation, MIME/size policy and outbound safety ports.
- Identity services and hashing now live in `@jini-ai/user-management` and `@jini-ai/user-management/server`; Identity tool registration composition is exported by the user-management server entry. Remove the former identity workspace dependency from CMS and exclude retired identity build output from packaging.
- BREAKING: CMS domain functions, constructors, lifecycle handlers and scalar/callback repository, event-bus, outbox and change-set methods use `(requiredArgs, optionalArgs)` object arguments. Optional configuration and seeds move to the second object. Entry/content-type transactions use `transaction({ fn })`; their authorization ports use required principal/permission/workspace fields plus optional entity scope in the second object. Error details, validation and ordering are preserved. Hosts must rewire their adapters and calls.
- BREAKING: Retire `./identity` and `./identity/hasher` CMS export targets after their source migration. Import services from the identity package; import the registration builder from `@jini-ai/user-management/server`.
- Settings and navigation conversions still owned by their active jobs are pending. Legacy core helpers and authorization callbacks remain compatible until those callers migrate.
- Correct `./media` runtime metadata to Node because its existing barrel exposes filesystem, crypto and native-transform adapters; `./media/import` remains universal.
