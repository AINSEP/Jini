## 0.7.71

- Settings routes: HTTP Kit and CMS now share one resume rule, error table, stream header set and protected-namespace check from `@jini-ai/core/settings`. HTTP Kit's live stream accepts `afterRevision`, sends `settings-resume`, treats an empty `Last-Event-ID` as no position, survives a brief poll failure, and takes an optional `writeFence`. CMS settings routes answer 503 while settings cannot start, and fixed sentences instead of an error's own text. Chat stores: every chat store now prepares messages the same way, through `@jini-ai/core/chat-storage`. The legacy SQLite store gains `createMessageEventAppender` for streamed replies, and the daemon's JSON and SQL conversation stores take the same preparation options as the chat stores. Stored schemas are unchanged and old rows still read. Markdown: chat and UI share one link rule from `@jini-ai/core/text` (UI still accepts `./` and `../`), and saved-memory previews open links in a new tab and keep table cells with backticked pipes whole. PDF and Word text: CMS and the file processor use the same PDF.js options and missing-package check. CMS reads Word files in the same worker, with the same size, time and memory limits, as the file processor. An app that bundles CMS must ship the `mammoth-text-worker.js` file beside the adapter. Spreadsheets: saving and exporting an XLSX file run the same checks as opening it. Validation rules over very large ranges are kept as ranges instead of being expanded cell by cell. Images: slide pictures, generated images and theme pictures take their type from the shared signature check, so GIF, WebP and AVIF are no longer labelled JPEG or PNG. Widgets: admin and CMS share the media editor rules from `@jini-ai/core/media-content-rules`. Agent harness: effort checks, model details and OpenCode setup share one cached model catalog. A run still continues when the catalog cannot be loaded.

- Remove an unused second parameter from the widget picker, media and MCP server list components.

## 0.7.70

- Load one language for the dock confirmation. Add loadAdminLocale for common copy, posts, plugins, security, shared controls and the dock.

- Continue and Retry keep working after a rerender of the same conversation. A failed Connect clears once a key is saved another way, and a key the provider refuses with 401 is said in plain words: the probe routes now answer `providerStatus`. A host with no API chat mode can set `byokRuntime.keySaved` so the API row reads "Key saved". The gap trailer may carry a note: `JINI GAP: <text>`.

- The docked chat takes the space between messages from the message list's gap alone. The chat pane's own bottom margin no longer adds to it, which had set each answer far below its question.

- Allow a host to open its own API settings from the assistant dock.

- Name field and attribute removal buttons with their row without changing the visible label.

- Add an optional Email tab for form notification rules, validate and preserve routing, and deliver answers to matching recipients. Enable hosts to create, find and separate reusable HTML blocks through the widgets library and page editors.

- Use TSX for admin examples, supply required panel and host options, and show typed callbacks for conversation references and tool confirmation.

- Show completed job attempts by name and result in background job timings.

- Keep masked tool diagnostics and matching HTTP references, mark rejected calls as failed and signal store close failures. Bound interrupted reply recovery, show draft slugs as text and guard term and newsletter edits against stale versions.

- Preserve a cleared token limit when autosave refreshes the execution settings form.

- Preserve question marks inside query values when redirecting legacy admin bookmarks.

- Filter timing and observability reads by architecture and literal computer model prefix. Hosts can supply both filters to the observability page. Include launch details on crashes. Support strict oldest-first retention and recording every database query as opt-in settings. Carry trace parents over worker and child messages, including isolated SQLite reads. Explain comparison failures in plain language. Keep a separate local failure record in the default SQLite server preset and in installed Electron apps with full tracing off.

- Read dropped media folders in bounded batches and report skipped entries.

- Let media hosts supply their own content label and description while retaining translated defaults.

- Handle failed media reads and cancelled permanent deletes, and allow host review in place of the default dialog.

- Apply the CMS `posts-published-at.sql` migration before saving editorial publication dates on posts and imports. Existing posts can still be listed and saved before migration. Future dates use scheduled publishing.

- Apply shared redaction to the API key form's status text and to provider tool loop run events.

- Link post settings and visitor assistant tabs to their panels and identify the active label.

- Recognize wildcard tool grants when comparing saved and live MCP tools.

## 0.7.68

- Add screen assembly helpers for plugins, agent plugins, providers, and external MCP settings. Hosts supply their ports, themes, product copy, and components from other packages.

## 0.7.66

- `useNativeFolderPicker` passes the rejection to `onFailed`.

- The form editor applies only the latest definition read, so an earlier read that lands late cannot overwrite a later one.

- Admin list screens read once per change: they listen to the content refresh bus only when the host passes no events port.

- The agent screen context and its hook are shared shell modules, so any admin domain can report what is open.

- The widget editor reports the open widget to the assistant's page context, as the page editor does.

- A browser's own `fetch` now works everywhere a port holds it. It was called as a method of the object that stored it, which browsers reject with `Illegal invocation`: a tab stream opened with headers never attached, and a host passing `window.fetch` to the chat transport, the BYOK turn, the A2UI action poster, the attachment validator or the embed widget's stream transport saw every request fail. `@jini-ai/core/contracts/runtime/testing` adds `browserLikeFetch`, a test `fetch` with that rule.

- The chat's runtime menu no longer shows a dead "Use API · BYOK — not configured" row. `ChatPane` takes an optional `onConfigureApi`; while API mode is unavailable the row reads "Set up", is clickable, closes the menu and calls it, and leaves the execution mode alone. Without the prop the row stays disabled as before, and once API mode is available it switches modes as before. `KitChatPaneProps` gains the prop. The admin assistant dock passes it and opens Settings > AI agent with `view=api-key` next to `tab=execution`. `ExecutionTab` takes an optional `apiKeyFirst` and, when it is set, shows the API key side with the key form even while the saved mode is Local CLI; arriving saves nothing. A click on either side of the switch, the highlighted "API key" side included, saves that mode as before and ends the view; an optional `onModeSwitchClick` tells the host about that click, and only that click. The settings screen drops the `view` value from the address (replace, not push) once the AI agent panel shows, so Back and a reload open the tab the normal way, and an unknown value is ignored. A key saved while the saved mode is Local CLI (only possible from that view, and not after a click on the switch) also makes API the mode; a failed save changes nothing.

## 0.7.65

- - `redirectLegacyHashUrl` takes an opt-in `fromAnyPath`: an old `#/…` link then redirects from any
    path, not only the bare base. Turn it on only if the host never uses `#/…` as an in-page fragment.
  - Navigation events are built with the injected window's `Event` constructor, so a window from
    another realm (a test DOM, a frame) accepts them.

- Replacing an Agent Plugin with one from another publisher now shows who it changed from and to, at upload preview, install, update and activation. The publisher is the declared publisher id when both revisions declare one, otherwise the manifest `author`. It is a notice only: what is admitted is unchanged.

- A host that can announce conversation changes (`refreshSignal.subscribe`, or `subscribeMessages` on the admin chats port) now replaces the five-second idle reload of the open chat.

- `redirectLegacyHashUrl` accepts an optional `{ base }`, so a host mounted at the site root (`base: ""`) gets `/#/dashboard` rewritten to `/dashboard`. Without it the base stays `/admin`.

- The shared tab stream now sends the headers a frontend session bridge asks for, so page tools reconnect after a reload. Pass the bridge's `openStream` arguments to `openTabEventSource` unchanged.

- Distinguish publishing history that is unavailable from history that has no entries.

- Clearing the max-tokens limit in model settings now saves `maxTokens: null`, which the execution-credential route accepts and passes to the host writer. Hosts must clear the stored limit on `null` and leave it alone only when the field is omitted.

- Admin list hooks (form submissions, forms, comments, redirects, widgets, menus, media, email templates, collections, roles, theme pages) now subscribe to the content refresh bus themselves, so a change made elsewhere shows without the host wiring an events port.

- Row buttons in admin lists (widgets, menus, posts, pages, media, comments, email templates, forms, taxonomy) now have a name of their own, such as `Actions for "Home (2)"` or `Trash: Promo`. The new `distinctRowNames` helper numbers rows that share a title.

- The workspace form now shows the name and slug as the server stored them after a save, without overwriting text typed while the save ran.

## 0.7.63

- The Skills screen and the external tool server settings offer "Try again" after a failed read. The add-server form says when an ID cannot be used.

- Copied error details now say when the error happened.

  - An assistant answer failure records `time` on its failure event and keeps it through save and reload. Older saved failures show no time.
  - Sign-in (`LoginDependencies`) accepts `redactionOptions` for the host's versions and redaction rules.
  - Skills, publish, owner recovery and media picker notices are stamped when the error is caught. Hosts that wrap `describeFailure` must forward the new `time` argument.
  - New optional `now` clock inputs let a host or test fix the time.

- Tab out of the model or effort menu now continues from its trigger. The Media page tabs move with the arrow, Home and End keys.

## 0.7.62

- Faster module loading: the large `exports` maps now use wildcard patterns. The same subpaths resolve to the same files, and private modules stay unimportable. Tools that enumerate `exports` keys directly will now see patterns.

## 0.7.59

- Keep the Agent Plugins, Observability and Integrations screens mounted when the language changes.

- For Dashboard, supply `components.Icon` in the host kit.

- For Dashboard, supply `query.useFetchQuery` in the host kit.

- For Dashboard, supply `query.useInvalidate` in the host kit.

- For Database, supply `components.Icon` in the host kit.

- For Database, supply `components.TabBar` in the host kit.

- For Database, supply `query.useFetchMutation` in the host kit.

- For Database, supply `query.useFetchQuery` in the host kit.

- For Database, supply `query.useInvalidate` in the host kit.

- For Import/Export, supply `components.Icon` in the host kit.

- For Import/Export, supply `components.TabBar` in the host kit.

- For Import/Export, supply `query.useFetchQuery` in the host kit.

- For Library, supply `components.FileDropzone` in the host kit.

- For Library, supply `components.Icon` in the host kit.

- For Library, supply `components.TabBar` in the host kit.

- For Library, supply `components.Toast` in the host kit.

- For Library, supply `hooks.useSettlementGeneration` in the host kit.

- For Library, supply `query.useFetchMutation` in the host kit.

- For Library, supply `query.useFetchQuery` in the host kit.

- For Library, supply `query.useInvalidate` in the host kit.

- For Sites, supply `components.Icon` in the host kit.

- For Sites, supply `hooks.useConfirmController` in the host kit.

- For Sites, supply `hooks.useFocusTrap` in the host kit.

- For Sites, supply `hooks.useNativeDialog` in the host kit.

- For Sites, supply `query.useFetchQuery` in the host kit.

- For Sites, supply `query.useInvalidate` in the host kit.

- For Skills, supply `components.ErrorNotice` in the host kit.

- For Skills, supply `components.Icon` in the host kit.

- For Skills, supply `components.SettingsDialogShell` in the host kit.

- For Skills, supply `hooks.useFocusTrap` in the host kit.

- For Trash, supply `components.InfoTip` in the host kit.

- For Trash, supply `hooks.useConfirmController` in the host kit.

- For Trash, supply `hooks.useFocusTrap` in the host kit.

- For Trash, supply `hooks.useNativeDialog` in the host kit.

- For Trash, supply `hooks.useSettlementGeneration` in the host kit.

- For Trash, supply `query.useFetchQuery` in the host kit.

- For Trash, supply `query.useInvalidate` in the host kit.

- For Workspace, supply `query.useCachedLoader` in the host kit.

- For Workspace, supply `query.useFetchMutation` in the host kit.

- For Workspace, supply `query.useFetchQuery` in the host kit.

## 0.7.58

- Let hosts supply the shared chat client's offscreen run completion port through the admin conversation hook.

- Allow hosts to supply the optional chat memory setting through the assistant dock.

- Translate the example placeholders in collection fields and widget region settings while keeping the example identifiers valid.

- The agent plugins, providers and observability screens now follow a locale change.

- Show a warning on a user message or assistant reply when saving fails. The assistant can still answer, and a later successful save clears the warning.

- Let the dock expose host-owned behavior settings, use the composer's Stop action on close when enabled, and omit the header indicator once the subagents preference appears in settings.

- Sidebar customization accepts `durable: true`: a change shows only after `SidebarPreferencesPort.save` resolves, and a failed save leaves the sidebar as it was. The default is unchanged.

- Keep memory controls, consent script paths, observability actions, and user forms usable in narrow admin views.

- The dialog focus trap now returns focus to the opener when a dialog uses `autoFocus`, and when nested dialogs close together.

- Replace the form editor history entry when a form is moved to Trash elsewhere and the editor returns to the list, including after the user confirms discarding an unsaved draft.

- The note shown when removing the only saved token of a provider is now translated.

- Show the full size and upload date in a tooltip when media card details are clipped.

- Dropping several files on the media library uploads all of them.

- Use secondary buttons for the Back and Cancel controls in the media picker.

- A slow media save no longer closes an editor opened after the one that saved.

- The menu editor now translates its stale menu notes, its load failure and the question asked before removing an item with nested items.

- Browser tool and plugin file errors no longer show an all-zero error reference when no incident was recorded.

- The title of the dialog that moves a plugin to the trash is now translated.

- Forget a saved key's verification result once its token is replaced.

- Scheduled actions can bind a tool and destination while allowing selected content fields to change, up to an approved call limit per run. The shared schedule form shows the content setting, which defaults to on. Turning it off makes changed input require approval again. Scheduled payments with these grants require a spending cap and separate approval for each payment.

  Host steps

  1. Pass `routineToolContentPolicies` to `RoutineService` for each eligible tool. Supply its explicit destination fields in `targetFields` and its content-only fields in `contentFields`. Include a tool only if its destination is determined by the fixed inputs across all approved calls.
  2. Show the shared schedule form or bind your schedule editor to `grants.allowContentChanges`. Treat an absent value as on. Preserve the value when editing other grants.
  3. Propose `varyingContent: { fields, maxCallsPerRun }` on each eligible approved action alongside the tool ID and complete reference input. Show the fixed destination, fields that may vary and the call limit before granting approval. Forward the same `actionGate` and `spendGate` on the scheduled run's `RunRef` for each call, including delegated calls and legacy run handlers. Supply a spend ledger for durable payment caps.

## 0.7.56

- Since 0.7.55, mounting an admin kit provider with a partial kit fails, even if the host force-casts the kit to satisfy TypeScript. Run `assertAdminKit` on the actual kit you pass to the provider and supply the bindings it reports as missing. Omit the `chat` or `mediaProviders` sections entirely when the host does not use them.

- Keep AdminKit getter bindings lazy and let hosts omit unused chat and media-provider sections.

## 0.7.55

- Replace the history entry when a clean form editor automatically leaves a form moved to Trash. Going Back from the list skips the trashed form.

- Let hosts override validated admin kit components within a single screen.

## 0.7.54

- `useAgentPluginDetailsModal` takes an optional `reporter`, so a failed package file read is recorded and shows its error id.

- Restore the dock header selector and add a stable marker for built-in chat headers.

- The page, form and widget editors return to their list when the open record is moved to Trash and there is nothing unsaved. With unsaved edits they stay, keep the draft and say the record is in Trash, as before.

- A new page's address follows its title on save even when the host passes no address rules to the page editor. A host's page update route must forward `pageSlugFromTitle`.

## 0.7.51

- Agent plugin rows keep the Inspect button at the same horizontal position. The "Built in" label moved out of the actions column and has the class `jini-agent-plugin-row-builtin`; rows that cannot be uninstalled keep an invisible placeholder in that column.

- Show the reported reason and code for unrecognized agent plugin upload refusals.

- The error-saving self-test answers `not_checked`, not pass or fail, for a check it had nothing to read for. The page's own successful, fast reads are left out of Requests. A refused export save that carries no code of its own is shown as `observability_export_save_failed`. A crash that cannot be saved on a read-only disk reports the disk's code instead of `ENOENT`. A refused clear that carries no code of its own is shown as `observability_clear_failed`.

- A menu opened in the assistant dock's header (settings, chat history) no longer closes by itself when the saved chat finishes loading. The header now stays mounted while the pane under it is rebuilt. A header button that gets focus back from the dock no longer opens its tooltip over the conversation after a mouse click. Keyboard focus still opens it. A scrolled chat list stays where it was when the load finishes.

- The chat dock pane entry now declares that it needs `react-dom`, like the other dock entries.

- The plugin uninstall dialog no longer has two controls named Cancel. Its corner control is now Close.

- Let people load more email templates when the server returns another page.

- The Media screen's video caption fields, the too-large-upload message and the failed load-more message are now translated instead of showing in English.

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

- Keep the opening composer’s text, folders and staged uploads while a saved conversation loads or while switching away. A load failure shows its reason and a retry action, and sending waits for the transcript to load.

- The package files window now mounts its discard question only when there is something to ask about, so a host kit without the dialog hooks can open it when nothing can be unsaved.

- When a plugin install or preview is refused with a code the screen has no translation for, the message now shows that code after the server's reason.

- A failed plugin preview or install now shows the server's own reason when the refusal has a code with no translation, such as an install that needs recovery. Before, it showed a generic line.

- Report when an enabled plugin could not start, with its reason and error code when available.

- The plugin screens read the list again after a refused enable, disable, remove or install. The server can save a change and then fail a follow-up step, which left the screen showing the old status until a manual refresh.

- Keep the composer, focus and attachments in place as the remembered chat loads.

- Probe an unreachable server as soon as the window gains focus or the network returns, and keep retrying after a probe fails.

- A routine reconnect of the settings change feed no longer re-reads every setting. The server now says whether it replays from the page's position, and gives a new page a position to resume from. With an older server, or when the position cannot be replayed, the page reloads as before.

- Include the total dropped reference count in static export reports and show when the report contains only a sample.

## 0.7.50

- The media edit panel takes the saved asset as its new baseline after a save, so a host that keeps it open can save a second time without a version conflict.

- When the assistant cannot start, the dock line, the page-wide notice and the agent list error keep the server's sentence, next step and error ID. Extra keys in a refusal body no longer hide it; only known fields are shown.

- A message queued behind a running reply is no longer lost when you switch chats and come back, even without a queue storage port. A message whose attachment was still uploading comes back held until the file is added again. Hosts that remount `ChatPane` per chat pass `queueMemory` (created with `createChatQueueMemory`; `useAssistantChats` and `useStoredConversations` return one).

- Drag menu items to reorder them or move them into another item. The existing move buttons remain available for keyboard use.

- The page and post editors no longer offer a public "view" link for a draft or a not-yet-due scheduled entry, which answered 404.

- The mail page and template editor are styled again. `@jini-ai/user-management/react/mail/email.css` now covers the `email-*` classes those views render, so hosts that mount them should import it. In `@jini-ai/admin`'s `screens/email/email.css`, the flat-panel, field-width, error and disabled-button rules no longer depend on a wrapper class that was never rendered, and rules for classes the screen does not render are gone.

- The buttons on a failed turn (Retry turn, Continue queue, Copy details, Switch agent) have their own `jini-` classes and a quiet, icon-height style, so they no longer take the host's filled button look.

- A refused turn is headlined with the server's own sentence; the error code and HTTP status follow in the details. `failureReason` now puts that sentence on the first line, and keeps the code line first when there is no sentence.

- Guard redirect and media changes with the loaded version. If someone else saves first, keep the draft and show a conflict.

- While a document rename is saving, its editor stays on that row: the name is read-only, Escape does not close it, and no other rename can be started until the save answers.

- Translate post save conflicts, slug refusals, preview prompts, and draft discard failures. Disable the conflict overwrite button while its save is pending.

- `McpUiHost` marks its wrapper `data-mcpui-capped` while `maxHeight` cuts the View's reported height, and the assistant dock now offers "Show in modal" for such a surface.

- Bulk "Move to Trash" in the media library acts only on ticked items that the current grid shows.

- `AgentPluginMemoryPanel` no longer asks for `dirty` on its controller, so a host can put it in the kit of the agent-plugins details modal without a type error.

- The menu editor no longer builds trees deeper than the server saves: drags and "+ child" stop at the nesting limit (5 by default, `maxDepth` on `useMenuEditor` when the server's limit differs). Menu items can now be moved under another item, or to the top level, from the keyboard. An empty `children` list no longer counts as a level in the menu depth check.

- Without trace reads, the Observability Database tab shows only the queries panel, and its subtitle now says so instead of promising query timings.

- Send only changed plugin provider settings so saving one field preserves newer values in untouched fields.

- A post editor conflict choice that fails ("Save anyway" or "Load latest") now says so beside the notice, with the error's own message, and keeps the conflict and the draft.

- A provider settings save made from an out-of-date card is now refused instead of merged. The card carries a `revision` of its saved public values; a save that sends it back gets 409 `PROVIDER_SETTINGS_CONFLICT` when they changed, and the form keeps your entries and shows the latest values. A save without `revision` works as before. Hosts with their own `PluginsPort` adapter need to forward `revision`; a save rule that can lock its store can compare `expectedRevision` again inside the write. A field saved as empty now reopens empty instead of showing its default.

- Select multiple media files to move them to Trash. Files that could not be moved stay selected, with an error next to each name.

- Offer server-side reuse of a saved publish credential when the host exposes it for a source control provider.

- Use the host’s primary button fill and text colors for primary actions in the workspace integration panels.

## 0.7.49

- An open Agent Plugin uninstall confirmation now stays bound to the port and plugin it was opened for. It closes when the host port changes or the plugin stops being removable.

- List enabled and disabled Agent Plugins together and let hosts offer confirmed uninstall of operator-installed packages with optional memory deletion.

- The analytics screen can say whether visits are being recorded. A host passes the optional `tracking` field (`{ active, setupHref? }`) on the analytics controller; without it the screen is unchanged.

- Show failures from composer capability sources and allow retry while keeping available choices visible.

- Allow confirmation buttons to publish an optional agent handle.

- Set or clear a video's WebVTT caption asset, language, and label from the media details dialog.

- Keep page, form, and widget drafts readable and stop saving when a previously loaded record disappears into Trash.

- A refusal sent as a flat `{ code, message }` body now shows the server's message, and its error id is printed with it in the embedded chat and in confirmation dialogs. `@jini-ai/admin` depends on `@jini-ai/protocol` to read these bodies.

- Allow load failure notices to receive the original error for host diagnostics.

- Show media upload dates in the viewer's time zone when the host does not supply a zone.

- Explain when a saved authenticator cannot be read and point the person to a recovery code or passkey.

- Allow saving a restored page after the editor loads it again.

- The page editor no longer imports the post-address rule itself. To let a draft page's address follow its title, pass `derivePostSlugBase` and `isAutomaticPostSlug` (from `@jini-ai/cms/posts/slug`) in the page editor dependencies; without them the address stays as stored.

- Let a draft page's automatic address follow its title until the address is edited or the page is first published.

- Keep every plugin row disabled while its own update is pending.

- Read legacy and nested API refusals consistently and preserve incident references from either format.

- `createServerReconnect` keeps probing after its timeout (every 5 seconds by default, `slowPollMs`) until the server answers, so the "unreachable" notice clears on an idle screen. Waiting requests still fail at the timeout. Pass the optional `onVisible` dependency to probe at once when the tab becomes visible again.

- Show the old and new publisher when a site plugin replacement declares a different publisher, including at preview, install, and activation.

- Restore the last saved chat display, plugin, or runtime preference when a save fails. The dock keeps the save error visible, and queued edits use the last successful value.

- Show and edit once and cron schedules in routine forms while keeping the default picker focused on recurring schedules.

- The schedule picker no longer offers a Once or Cron tab to a picker hook that has no setter for it, and a routine binding without `allowOnceAndCron` hands on none. A saved once or cron schedule is still named on the trigger.

- A reopened collection entry shows its current status and content. It was painted once from the cached read, so an entry published a moment earlier still showed as a draft. A newer read now replaces the copy unless it has unsaved edits, and a JSON field follows the replaced value.

- Saved connections show the chosen option's name instead of its stored code, a failed request to a hosted MCP server says so in plain words with the underlying cause, and the "not loaded" line reads correctly for one tool and no longer lists "*" as a tool.

- Cookie Consent warns while the published privacy page still carries the "ADD YOUR CONTACT EMAIL" prompt; it does not block publishing. Unmanaged content without a file name is now listed by its tag, so each finding says where it is.

- The buttons on the database screen, including "Plan migration", now use the standard button classes.

- A form editor opened again over a cached read no longer stays on "Loading form…". The read tag was an empty object, which the query cache treats as unchanged, so the fresh result kept the previous editor's tag and was never applied.

- A refused form save now shows the server's reason next to the Name and Slug fields, and the server's message instead of "save failed", also when the host's transport throws its own error class.

- A stored or typed name with an underscore, a capital or a dot (an email template field, a form answer key, a provider or plugin id) no longer crashes the screen that shows it. These names now pass through `agentHandleSegment` before becoming part of an agent handle. Names that were already valid keep the same handle.

- Removing a token that a site still uses now says so and what to do, instead of showing only the `KEY_IN_USE` code (the code stays at the end of the message).

- The "Add server" form no longer tells you to leave a field blank to keep a stored token or secret; only a saved connection does.

- The Agent Plugins upload dialog no longer says a new plugin stays off. A first install is switched on, and the button, description and success message now say so; a replaced or updated plugin keeps its on/off setting.

- Closing an Agent Plugin's memory dialog with unsaved text now asks before discarding it (close button, backdrop and Escape). A host that passes its own memory hook returns `dirty` to get the prompt. The preview modal no longer reacts to Escape pressed inside a dialog stacked on top of it.

- The restore screen shows the restore point's time in the viewer's time zone and describes what it counts in plain words.

- Row buttons on the menu and redirect screens now name the menu, item or path they act on for assistive technology.

- The secrets screen no longer lists a connector as a saved token when nothing is stored for it, for example one that was never signed in.

- A publish token that works for more than one host is now listed under each of them. Before, a token saved on one host's card could move to another card after a reload.

- Keep surrounding page markup unchanged when editing source HTML.

- Wait for the saved credential check before listing models in Execution settings. When the provider requires a key and none is available, leave discovery idle.

## 0.7.48

- New app identity settings screen (name, icon, web address) at `@jini-ai/admin/screens/app-identity/AppIdentity`, with `useAppIdentity` taking the host's load and save. Hosts style `jini-app-identity-page` and `jini-app-identity-icon`. No assistant tool is included; a host registers one over the same port.

- Keep admin chat bindings compatible with the exported chat components and save outcomes, including older hosts whose save callback returns no result.

- A deleted content type no longer offers "Edit fields", and the rest of the consent overview tab is translated in every supported language.

- Saved access tokens: a failed removal of a project key the site does not use now shows its error, a failed re-read after a successful removal is reported as a load problem, and removing an external MCP server that the assistant is still running now says to restart the assistant.

- The "Use a saved key" dialog and the plugin turn-off confirm titles are now translated in every shipped locale.

- The assistant dock no longer adds a "stopped without reporting a cause" card to a turn that already shows why it ended.

- Keep app identity edits when an earlier load finishes after a successful retry.

- The Integrations screen takes a host `tabs` list (`defaultProvidersTabs` and each default tab are exported) and an optional `description`. `bindProvidersPanels` returns External MCP and Always allow as standalone components for mounting elsewhere. Hosts that pass nothing see no change. Each tab now runs its own hooks, so a tab the host leaves out makes no requests, and without a `tabId` the screen keeps the selected tab itself. Tab ids are unchanged and nothing stored changes.

- The "Leave without saving?" prompt is now part of the shared common dictionary, so every editor shows it in the chosen locale.

- Comments, forms, widgets, redirects, SEO and the always-allow list now show why a load failed, with the error code, and offer Try again.

- The media preview's content-type lookup now gives up after 60 seconds instead of staying pending.

- Save preference edits in order and keep the latest choice and its save status visible.

- Keep optimistic settings and save errors scoped to the selected preference namespace and name.

- Confirm dialogs for plugins and collection lifecycle actions put Cancel first and the action last, at the end of the row, like the shared confirm dialog. The notification sound and desktop settings show a switch instead of a grey On/Off text button.

- Plainer admin screens. The authentication intro and provider tabs say what signing in looks like today instead of developer notes. The form editor's provider and spam-protection notes are plain, translated and spaced. The own-key form no longer shows a red error before a key has been entered. Cookie consent lists a repeated finding once, with each file it was found in. A form submission shows the answers first and keeps its schema hash under "Technical details".

- Storage, Database and Email screens now match the other admin screens. Storage has a section label and description, even spacing between cards and plain lists. "Plan migration" and "Use this provider" look like buttons. The mail views have a stylesheet: import `@jini-ai/user-management/react/mail/email.css` once.

- Taxonomy: a refused delete no longer reappears as a page error when you start or cancel another delete.

- Show the browser-agent access switch as on when it is on.

- Use contrasting theme colors for sent messages in light and dark mode.

- Give the chat title a larger rename target and use the available header space. Widen the chat list, move deletion into each row’s actions menu with a larger touch target, and mark scrollable model choices with edge shadows. The fallback list now reads “Suggested models”.

- Menu refreshes wait for a pending save to settle and compare against the saved version, so the editor does not show a conflict for its own save.

- Return a content hash when reading or saving a theme file. Hosts can supply the file reader on save to reject changes to a newer or removed file. The theme file editor keeps conflicting drafts until the editor chooses to reload.

- Show and announce the save status next to custom instructions, using the result of the settings write.

- Hosts can add buttons beside the assistant title and pin a row above the Chats list. The title keeps its own accessible heading.

- Hide the tab bar on the live Security page when Access Tokens is the only available panel.

- Two plugin leaves mount without the full `AdminKit`: `SelectedAgentPluginTray` takes `IconComponent`, and `ProviderSettingField` takes `SecretInputComponent` for secret settings. Both default to the kit.

- Localize queue recovery actions, publishing history labels, and run completion notifications.

- Translate widget choices, file and instructions save errors, and the username length hint.

- The media library now works with hosts whose storage is only files. `MediaApiPort.trash` is optional; without it the card and the edit panel offer permanent deletion behind the confirm dialog, and no trash filter or trash action is shown. The card menu gains "Replace file" when the host allows replacing. An asset with an empty creation date shows no date.

- Show the media title tooltip only when the name is truncated, including after resizing.

- The package-files viewer can highlight source. Set the new optional `codeHighlighter` on the admin kit (usually `createCodeHighlighter()` from `@jini-ai/ui/renderers`); the viewer passes it to `components.CodeWithLines` with a `language` taken from the file name. A host whose `CodeWithLines` forwards only some props needs to forward these two. Without a highlighter the text stays plain.

- Show View Template when a page uses a named template, including a resolved theme default.

- Describe plugin source, access, and status in plain language.

- Apply provider settings styles to the field, required marker and custom input.

- Menu editors remember refresh notifications received during their first load and recheck the menu once it opens.

- The recent entries widget settings now match what the page shows: the default layout is named "List", Sort and Columns appear only when they have an effect, and a cleared "Max items" no longer blocks saving.

- Explain that restoring can discard changes when the number of affected changes is unknown.

- Refresh open menus after an assistant run. Return to the list for a removed menu, or keep unsaved edits visible with a notice.

- A failed save in the media providers tabs (`@jini-ai/ui` and `@jini-ai/admin`) now shows the reason after the label, and so does a failed load, scan or save in the project locations tab. Saving settings for a media provider that has no stored key is still refused, and the message now names the provider and says it needs a key.

- The assistant dock's saved choices (display, Agent plugins, runtime switches and Reply length) now show what was stored once a save succeeds. Before, a value the server adjusted, or one changed elsewhere, could stay hidden behind the choice you made.

- Keep Redirects and Collections columns readable, scroll wide tables within their own region, and reveal long paths on hover or keyboard focus.

- New optional stylesheets `@jini-ai/admin/react/data-table.css` and `@jini-ai/admin/media/react/media.css`. `@jini-ai/ui-kit/react/native/styles.css` now also styles the menu, the tooltip, danger and warning buttons, form fields (text, text area, select) and toned notices. The media library's text can be translated with the `media()` option `useMessages`, and the text ConfirmDialog supplies itself with the KitProvider prop `confirmLabels`. English stays the default.

- Hide the Security tab bar when only one panel is available and retain the panel name.

- - `ChatPane` and `Composer` take `workingDirectoryIcon`, a Remix Icon name for the composer's
    working-directory button. The default is still `folder-line`.
  - `createMcpOnlyToolPolicy` takes `subagents: true`, which allows delegation and keeps every other native
    tool denied. The default is still off.
  - The external driver reads `toolId`, `tool_id` and `name` as the id for `describe_tool`, and
    `max_results` as the limit for `search_tools`, like the MCP tool server.

- The Observability screen is now split by kind of work: Overview, Pages, Server requests, Database, AI, Outside services, Background jobs, and Errors and crashes. The timing tabs appear when the host passes `readSpeed`; they show count, failures, percentiles and the slowest run, each example can be opened into its steps, and time window, app version and chip filters apply across tabs. Errors and crashes lists how each launch ended. New server routes serve these reads. Hosts: `readSpeed` is a `TracePort`. A Clear button appears only when it has `clearTrace`; the clear route needs `system.write` and `clearTimings`. Use `hiddenTabs` to leave tabs out and `extraTabs` to add your own at any position. Queries now sits under Database, tool gaps under AI, recent errors under Errors and crashes, and the providers note under Overview; old `?tab=` links still open the right tab.

- Show the server's theme file save error and confirm before reloading over unsaved edits.

- Theme file saves with an expected hash require version checking. The editor sends a precondition when the host advertises support and can still save on hosts without version checking.

- Display deleted dates in the admin locale and allow hosts to supply their own formatter.

- `FileDropzone` takes `pickerRef` so a host button can open the file dialog (`FileDropzonePicker`). A tab with a tag now gets a spaced accessible name. Two Chinese key warnings use a full-width comma, and an unused library-screen string is gone.

- Stylesheets no longer read CSS variables that nothing defines.

  - `@jini-ai/ui` `variables.css`: material roles (panel, overlay, control, border width) now have values without a theme loaded.
  - `@jini-ai/office`: sizes, fills, weights and selected/danger states in the PDF, Docs, Notes and Stickies stylesheets have fallbacks. The slide dialog scrim uses `--jini-overlay-bg` (it used the blur filter as a background, so there was no scrim).
  - `@jini-ai/admin` `themes/default/admin.css`: defines the `--jini-admin-*` names its screens and shell read, at zero specificity, so a host's own values still win.

- Describe visitor chat widgets by what visitors get and show download size separately.

- - A failed pause or delete on the webhooks tab now shows above the list instead of replacing the whole tab.
  - The delivery log no longer says it lists every attempt; it shows the most recent ones.
  - A Media widget item with no caption of its own now renders the library caption, as the editor's placeholder shows.

## 0.7.47

- Outline the conversation list's tick boxes clearly in light mode too.

- Show the conversation list's delete button on touch screens, and use readable ink for its heading, search hint and active row.

- Raise the default chat palette's muted, faint and danger colors to readable contrast.

- Dialogs built on the media edit lifecycle no longer close on a click in their own padding or a drag that ends outside; a backdrop click does nothing once a field has been edited.

- Empty Posts and Pages lists now have a create button, and the media edit dialog has a close button at its top right, styled by the new `screens/media/media.css`.

- The remaining admin screens that fail to load now say what failed, show the server's reason and offer Try again (Plugins, Taxonomy, Menus, the menu editor, Analytics, the Database timeline, the visitor assistant's saved settings and cookie consent readiness). Email reads that had no Retry button now have one, and a refused read shows the server's code. `useCursorPages` has a new optional `reload` that reads the first page again.

- A screen that fails to load now says what failed, shows the server's reason and offers Try again (Posts, Pages, the page editor, Media, Library documents, Collections, collection entries, Cookie Consent). Pass `LoadFailureNotice` from `@jini-ai/ui/panel-kit` as the optional kit component of the same name to match the rest of the host, and load `@jini-ai/ui/load-failure.css`; without it admin draws a plain box.

- An agent plugin row no longer repeats its description when the details are open.

- The Agent Plugin row eye button has a tooltip. `AgentPluginsPort` takes an optional `getAgentPluginFileContent`, which the package files viewer uses for files listed without text.

- `navigate` with `replace` now keeps the entry's `history.state`, and hash-mode subscribers are notified even when the address was changed outside the router beforehand.

- Sidebar customization takes `linksScroll: 'page'` to leave scrolling to the host page, and a `Checkbox` for the link list. The default checkboxes now carry the shared kit checkbox classes.

- The Observability "Tool gaps" tab groups identical entries with a count and last-seen time, shows readable dates, keeps ids under a Details disclosure and reveals long lists with "Show more".

- A CLI rescan in Settings or in the chat dock now reaches the other one, and other open tabs, at once. Before, the dock's model picker could keep its old list for up to 15 minutes.

- `ChatFab` takes an opt-in `reserveSpace` prop that publishes `--jini-chat-fab-reserve` on the document root, so a page can add bottom padding and keep content clear of the button.

- Hosts can now tell a message the person typed from one sent by code. `runContext` receives `origin`: `'composer'` only when the person typed and sent the words, `'programmatic'` for anything code wrote or sent, including a draft code filled and the person then edited. Treat an absent value as `'programmatic'`. `useComposerVoiceInput` now inserts transcripts with `composerHandle.insertDictation` when the composer has it, so microphone dictation counts as `'composer'`. `insertText` stays `'programmatic'`. A host that rewrites the person's own draft, for example to redact it before sending, can call `composer.setDraft(text, { keepOrigin: true })` to keep its origin.

- New opt-in stylesheet `@jini-ai/chat/react/styles/conversation-list.css` styles the conversation list and title. The admin `dock.css` no longer repeats those rules: a host that loads it must now also import `@jini-ai/chat/react/styles/conversation-list.css`, before `dock.css`, to keep the same look.

- Date cells in admin list tables carry a `date-cell` class, and `@jini-ai/ui/styles/admin.css` keeps them on one line.

- The deployment overview now says "Not available yet" for the full-site option, in plain words, in every locale.

- Trash can keep its registry in JSON files an app already has (`@jini-ai/cms/trash/adapters/file-registry`), read in place with no migration. The host passes `withFileLock` and `writeJsonFileAtomicAsync` from `@jini-ai/platform/fs` as `io`. Retention can be `"forever"`, so entries stay until someone deletes them permanently; the list tool then reports no removal date, and the admin trash screens show "Kept until deleted". `daysRemaining`, `trashDaysRemaining` and the trash page's `retentionDays` can now be `null`.

- The Media library accepts a file dropped on it: the Upload dialog opens with that file, under the same size and type limits as the file button. Dropping a file elsewhere on the screen no longer navigates away.

- A page that fails to load in the editor now shows the server's own message and code, and a page that does not exist says so, instead of only "failed to load page".

- `useAssistantChats` takes an optional `pickConversation`, used when no last conversation is remembered (or the remembered one is gone). `pickNewestIdleConversation` is a ready picker. Without it an empty new chat opens, as before.

- The post and page lists show about 20 characters of each title with an ellipsis. The full title appears in a tooltip on hover or keyboard focus, and a blank title reads "Untitled".

- The sidebar collapse button shows a panel icon whose chevron points the way the panel will move, in place of a shape that read as code.

- Sidebar: a group without a heading no longer shows "Ungrouped" while links can be reordered.

- The taxonomy row menu takes keyboard focus when it opens, so arrow keys, Home, End and Escape work in a browser.

- The external server tool picker now ticks every tool for a saved `*` grant, and keeps `*` on save unless a tool is unticked.

- A widget's "where used" list now gives each source its own kind (`region`, `embed` or `field`) and, where the source can be read, its title, entry kind and slug. The widget editor shows the title with a link to the source instead of a bare id. Route hosts can pass `postRepo` to name posts and pages.

## 0.7.46

- The slide, header and footer HTML boxes show their markup indented, one element per line. Opening a slide does not change its saved HTML. `prettifyHtml` moved to `@jini-ai/core/text`. It now also indents SVG shapes and keeps an empty element on one line. `@jini-ai/admin/pages/lib/prettify-html` still exports it.

## 0.7.44

- A tab whose build was replaced is no longer reloaded automatically. The view shows the failed import and a Reload button, also for Vite's "Unable to preload CSS" error and for lazy views under a plain `KitErrorBoundary`. `tryReloadStaleChunk` is deprecated and refuses to reload a hidden page.

- Center failed-tab recovery with a single Retry or Reload action and hide page toolbar actions while the tab is unavailable.
- Apply lazy outlet recovery to the media picker overlay.
- Recover stale lazy pages and tabs with one guarded reload and a branded Reload action. Show actionable details for other load failures.
- Restore dark-theme contrast for checked chat settings, checkmarks, and menu controls.

## 0.7.28

- Release 0.7.28. No functional change in this package; versions move together.

## 0.7.27

- Drop the unused `connection-tool-cap-reached` drift copy; the refusal reason no longer exists.

## 0.7.23

- The plugin viewer accepts a host-bound file tree through `AdminKit.fileTree` (pass `@jini-ai/ui`'s `FileTree`) and keeps its existing viewer for kits without one.
- The routines screen labels `once` and `cron` schedules and shows skipped runs as "Skipped". Daemon support ships in `@jini-ai/daemon` 0.7.23.

## 0.7.20

- Forward `defaultReasoning` in agent and model projections.

## 0.7.19

- Improve CMS slug diagnostics and handle model inventory refreshes after restarts.

# Changelog

## 0.7.18

- Forward the fork-from-message action through the assistant dock so hosts can offer a split button beside Copy.

- Ship the email template editor stylesheet beside its JavaScript entry.

## 0.7.6

### Changes

- Ship opt-in `dock.css` for the assistant dock and chat pane, with a stacked footer that keeps actions above usage and spaces terminal notices even when usage is absent.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, the extraction from the CMS host into Jini and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Publish compiled admin entry points, fix conversation pin controls, and keep email template previews in sync with the selected template.
- Keep matching terms visible in pinned lists and harden plugin and routine error lookups.

## 0.7.2

## 0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [fedca02]
- Updated dependencies [11ce174]
- Updated dependencies [3a9fcc6]
- Updated dependencies [8fe045b]
- Updated dependencies [c393010]
- Updated dependencies [ce9e9dc]
- Updated dependencies [1838089]
- Updated dependencies [df2698c]
- Updated dependencies [4044fe3]
- Updated dependencies [0ccd93c]
- Updated dependencies [a6e4a75]
- Updated dependencies [42cfff7]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [39cf677]
- Updated dependencies [66bf2d2]
- Updated dependencies [291a220]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [1cf0306]
- Updated dependencies [39cf677]
  - @jini-ai/agent-plugins@0.7.0
  - @jini-ai/cms@0.7.0
  - @jini-ai/core@0.7.0
  - @jini-ai/ui@0.7.0
  - @jini-ai/agentic@0.7.0
  - @jini-ai/ui-kit@0.7.0

## 0.6.22

- Form submission detail shows a failed email notification and the field errors of an imported submission that did not pass the form checks. `FormSubmission` gains optional `notificationDelivery` and `validation`.

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.13

### Patch Changes

- fddd084: Allow consent-enabled static HTML exports with native reopening controls and denied visitor defaults. Keep reopened preferences at the banner position and show dynamic-code help through the shared info-tip.
- 0728914: Engine guard clean-up (`pnpm guard` 106 -> 0): layer, subpath-isolation and module-state findings fixed by moving
  shared contracts to their owners instead of reaching across domains. Additive public API: `@jini-ai/core/filesystem`
  (guarded-reader contracts), `useFetchQueryScope` from `@jini-ai/ui` fetch-query (per-provider query scope),
  `@jini-ai/chat/react` re-exports of the accepted-input, run-state and agent-plugin chat-state helpers. The Claude
  filesystem probe cache in `@jini-ai/agent-runtime` is instance-owned. No behaviour change intended; host-facing
  breaks are listed in `owner-store-to-server` and `guard-host-ports`.

## 0.6.12

### Patch Changes

- consent settings: per-site `'unsafe-eval'` toggle.

## 0.6.11

## 0.6.10

### Patch Changes

- e27fa91: Removed the `./server` export subpath. It held only the Composio integration, which moves back
  out — now `@jini-ai/integrations/composio`, a subpath of `@jini-ai/integrations`
  (`packages/integrations/`; see that package's own changeset for the full history). `jini.entries`
  drops its `"./server": "node"` entry, and the `@jini-ai/protocol` devDependency (which existed only
  for composio's type-only `JsonValue` references) is removed. No other consumer imported
  `@jini-ai/admin/server` — nothing else needs an import-path change.
- cc33cf1: Folded `@jini-ai/composio` into `@jini-ai/admin` as a `./server` subpath, and retired the package.

  Composio's only consumer is the admin surface, so a standalone package was a boundary that bought
  nothing — the same reasoning that retired `@jini-ai/ui-core` into `@jini-ai/ui/core`. All 11 source
  files and 8 test files move as-is; no production logic changed.

  It lands under `./server`, not `./core`, because it imports `node:fs`, `node:crypto`, and
  `node:path`. `/core` is the framework-free, DOM-free, universal layer, and that property is what
  makes it installable without React — it is not a general-purpose home for anything non-React.
  `jini.entries` now reads `{".": universal, "./core": universal, "./browser": browser,
"./server": node}`. `@jini-ai/protocol` becomes a **devDependency**: all seven references are
  `import type { JsonValue }`, so admin's consumers pay nothing at runtime for this.

  **Composio's tests had never been type-checked.** Its `tsconfig.json` set `include: ["src"]` while
  its tests lived in a top-level `tests/` directory, so `tsc` never looked at them, and `vitest` does
  not type-check. Twenty errors under `exactOptionalPropertyTypes: true` — a setting predating the
  package — had been latent since its creation. Admin co-locates tests under `src/**/__tests__/`,
  which `include: ["src"]` does cover, so the move surfaced them; it did not cause them. Nineteen
  were mechanical fixture shapes. The twentieth was not: a `credentialStore.set` fixture in
  `service.contract.test.ts` was missing `accountLabel` **on purpose**, simulating a persisted record
  without one so the test could assert the resulting rejection path. "Fixing" it to satisfy the
  compiler made the request match instead of mismatch and broke the test at runtime; it is now
  preserved verbatim behind a documented assertion. No production type was widened to satisfy a
  fixture. `src/server/**` keeps composio's own 100% coverage threshold via a scoped glob rather than
  promoting it package-wide onto `/core` and `/browser`, which never carried it.

  **`@jini-ai/composio` is retired, not versioned forward.** It was published (0.1.0, 0.2.0, 0.2.1 —
  a longer public life than ui-core's single version), but has zero consumers: no source file,
  package.json, or lockfile in either this repo or the first host has ever referenced it, verified with a `-S`
  pickaxe over full git history rather than current state alone. Deleting the source does **not**
  unpublish anything — 0.2.1 stays installable and no existing build breaks — so a deprecation-stub
  package was judged not worth keeping alive for a name nothing needs. Whoever runs the next release
  should follow up against the registry with:

  ```
  npm deprecate @jini-ai/composio "Merged into @jini-ai/admin; import from '@jini-ai/admin/server' instead."
  ```

  One caution for anyone re-examining that consumer question later: composio's CHANGELOG for 0.2.1
  says "Verified against a real external consumer (the first host...)", which reads like direct evidence of a
  dependency. It is not. That exact sentence appears verbatim in 23 other packages' CHANGELOGs — it
  is boilerplate from a repo-wide `main`/`types` resolution fix that was batch-applied, not a
  composio-specific claim.

  Composio's `source-map.md` is carried forward to `src/server/source-map.md`. Its package-level
  `UNLOCKED.md` is not: it tracked admission evidence for the locked/incubating gate removed
  2026-07-28, and its one substantive point is covered in more detail by `source-map.md`. The root
  `UNLOCKED.md`'s composio entry is deliberately left untouched as historical record, per that file's
  own header.

- 82ed2d3: Media, SEO and widgets require FetchQueryProvider. Successful media refreshes clear errors; editor reads request fresh versions. Remove redundant settings-loader/provider reads and limit media invalidation to the library. Retain the exported headless entry-picker controller as deprecated pending owner-approved removal.
- ea8d883: Restore host media-prefix invalidation while isolating provider queries, and validate single-owner SEO form reads.
- ea8d883: Skip cross-origin image HEAD probes, translate social image warnings through the SEO translator, and use the existing warning notice class.
- 1c5d476: Hydrate reopened SEO forms from the fresh settings read through the shared query loader so cached default values cannot hide newer settings.

## 0.4.13 — 2026-10-22

- 2026-10-22: Consent banner editor sections and preview, redirect list fixes, media lightbox via @jini-ai/ui, media provider tab fixes, coverage.

## 0.4.12 — 2026-10-16

- SEO: searchable entry picker and grouped per-entry form (6c128f9d); image fields name the file, styled analysis, slug for same-titled entries (bc1dbf0d); one Social preview section with an optional "Customize for X" (ff1a709f); X/Twitter labels, file names with extensions, muted inherited site-default image (4919371d); "Using image from page content" when the share image comes from the page (746457d9).
- Peers: `@jini-ai/ui` `^0.5.5` (grouped Select) and `@jini-ai/cms` `^0.5.13` (share-image source).

## 0.4.11 — 2026-10-14

- `FieldAttributesDialog` and `SitemapModal` use the neutral `jini-domain-dialog` class instead of a host-named one; hosts style `.jini-domain-dialog` (47b9fa4f).
- Rides along, no API change: forms option row keys come from the editor's own row list instead of a module-level counter (6281ddc8); redirects imports its shared widgets directly instead of the React barrel (9b45c742); comment scrubs (8e508fb6, 6281ddc8).

## 0.4.10 — 2026-10-13

- Forms HTML starter: URL fields emit `type="text"` plus the registry's URL hints (`inputmode`, `autocomplete`, `spellcheck`, `autocapitalize`), so bare domains such as `example.com` are no longer refused by the browser. CMS peer floor ^0.5.11.

## 0.4.9 — 2026-10-13

- Sitemap modal: Regenerate no longer reads `/sitemap.xml` twice. The regenerate mutation already invalidates the cached sitemap read (since 1c5d476f), so the modal's extra refetch is gone; the modal still shows the fresh XML after a successful regenerate and keeps the old XML after a failed one.

## 0.4.8 — 2026-10-13

- Share-image warning checks decoded size against 1200×630 (width and height independently; was width ≥ 600). New copy key: `The share image is only {height} px tall; use an image at least 630 px tall.`; the width key now says 1200 px.
- SEO rules import `interpolate` from the universal `@jini-ai/ui/i18n`, so the SEO entries stay React-free. UI peer floor ^0.5.1.

## 0.4.7 — 2026-10-13

- Accept UI ^0.5.0 for the chart contract extraction.

## 0.4.4 — 2026-10-08

- Desktop 0.1.13 release fixes: see commits a2659d24 (admin), 5695a7c3 (chat, agent-runtime), 8ad4ac5c (devops).

## 0.4.3

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.4.2).

## 0.4.2 — 2026-10-05

- Catalog provider settings: on a host without `saveChanges`, a provider the last read did not return (a catalog-only provider's first key or settings) is now written instead of silently dropped while the tab reported Saved.
- `RowMenu`: positioning and click-outside are tracked from the menu's callback ref (`trackOpenMenu`); `RowMenuState` is an exported interface and its `menuRef` accepts both callback and object refs. Behavior unchanged.
- Entity fields: both `Select`s share one `selectTranslate` adapter, so the boolean field's `Select` copy also goes through the host dictionary.

## 0.4.1 — 2026-10-04

- Media cards show the original file size and upload date (`formatUploadDate` exported from the media barrel); a null size is hidden.
- Menu ports accept entry targets with an optional `lastKnownHref`.
- Internal `@jini-ai/*` dependencies are caret ranges (`workspace:^`) instead of exact pins, so a host on a newer patch resolves a single copy without an override.

## 0.4.0 — 2026-10-02

### BREAKING

- Shell copy is host-neutral and public APIs use object argument contracts; theme/process handoffs are archived.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## 0.6.19

- Add portable Forms admin screens, HTTP/memory adapters and core-port conformance under ./forms\*.
- Add composable comments admin queue/settings module with HTTP and memory adapters and API conformance.
- Add portable redirects admin module, React list, HTTP/memory adapters and API conformance.
- Add portable SEO admin settings, sitemap viewer, entry overrides and analysis with HTTP/memory adapters and API conformance.
- Add composable widgets admin screens, headless controllers, HTTP/memory adapters and API conformance.
- Media Providers tab on hosts without `saveChanges`: saving the first key or
  settings of a catalog provider the last read did not return now writes them
  (previously nothing was written, yet the tab showed "Saved").
- Fix strict compilation of entity tables and integration/session test fixtures
  with explicit row, deferred-promise and tuple types. Runtime behavior and test
  assertions are unchanged.

- Replace the removed connector integration import guidance with host-owned connector ports. Keep the allowed React agentic helpers in their original package.

- Adopt shared kernel contracts and preserve the module rationale in neutral documentation.

- Complete object-argument calls in Sidebar, RowMenu and ConfirmDialog, preserving
  preferences, routing, tone precedence, selection and agent handle behavior.
- Merge every per-request `HeadersInit` form through `Headers`, with case-insensitive
  overrides and no input mutation. Clarify host-owned route factories, restore
  ceremony inputs and the need for a host restore capability before offering media undo.
- Add caller and header regression tests; execution is deferred by owner directive.

- Restore the HTTP transport's 60-second deadline with a `timeoutMs` override and
  caller-signal precedence. Restore typed network/timeout and unparseable-5xx
  failures with neutral API messages; inject page-unload detection through the host.
- Expose success response headers through `request`'s optional `onOk({ response })`
  observer, preserving JSON return values for ETag / If-Match route adapters.
- Honor `defaultPanelId` in dashboard navigation and agent-page maps while keeping
  the conventional dashboard-root default. Clear local authentication after failed
  logout so a session-error retry cannot restore the old principal.
- Add regression tests for these audit fixes; execution is deferred by owner directive.

- Add a manifest-driven AdminShell with injected session/navigation ports, host API
  and workspace scope, feature contributions and persistent assistant-pane slots.
- Add a query-preserving shell navigation adapter and generalized shell regression
  tests. Barrel/subpath wiring and verification remain coordinator follow-ups.

### Admin extraction integration

- Wire `./react/shell`, `./react/entities`, and `./browser/shell-navigation` with
  browser runtime metadata, and expose their APIs through the existing barrels.
  Export the framework-free shell contracts from the core and ports barrels.
- Add generic entity index, list, detail and create/edit screens over the entity
  port, with injected translation/navigation and AdminShell route contributions.
- BREAKING: Admin helpers, error constructors, client/transport factories, browser
  navigation and converted service-port methods now take required and optional
  argument objects. Fetch, browser and preference persistence dependencies are
  injected ports. Pass `{}` for input-free and optional-only service-port methods,
  and update custom route factories and injected component hooks.
- Integration verification is pending. The active Sidebar/RowMenu and entity/menu
  port owners must finish their remaining convention changes before release.
- BREAKING: Embed marker helpers take `{ el }`; the React editor adapts these
  object APIs to the upstream editor callback contracts without changing markers.
