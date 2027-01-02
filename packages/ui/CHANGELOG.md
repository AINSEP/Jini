## 0.7.71

- Settings routes: HTTP Kit and CMS now share one resume rule, error table, stream header set and protected-namespace check from `@jini-ai/core/settings`. HTTP Kit's live stream accepts `afterRevision`, sends `settings-resume`, treats an empty `Last-Event-ID` as no position, survives a brief poll failure, and takes an optional `writeFence`. CMS settings routes answer 503 while settings cannot start, and fixed sentences instead of an error's own text. Chat stores: every chat store now prepares messages the same way, through `@jini-ai/core/chat-storage`. The legacy SQLite store gains `createMessageEventAppender` for streamed replies, and the daemon's JSON and SQL conversation stores take the same preparation options as the chat stores. Stored schemas are unchanged and old rows still read. Markdown: chat and UI share one link rule from `@jini-ai/core/text` (UI still accepts `./` and `../`), and saved-memory previews open links in a new tab and keep table cells with backticked pipes whole. PDF and Word text: CMS and the file processor use the same PDF.js options and missing-package check. CMS reads Word files in the same worker, with the same size, time and memory limits, as the file processor. An app that bundles CMS must ship the `mammoth-text-worker.js` file beside the adapter. Spreadsheets: saving and exporting an XLSX file run the same checks as opening it. Validation rules over very large ranges are kept as ranges instead of being expanded cell by cell. Images: slide pictures, generated images and theme pictures take their type from the shared signature check, so GIF, WebP and AVIF are no longer labelled JPEG or PNG. Widgets: admin and CMS share the media editor rules from `@jini-ai/core/media-content-rules`. Agent harness: effort checks, model details and OpenCode setup share one cached model catalog. A run still continues when the catalog cannot be loaded.

## 0.7.70

- Continue and Retry keep working after a rerender of the same conversation. A failed Connect clears once a key is saved another way, and a key the provider refuses with 401 is said in plain words: the probe routes now answer `providerStatus`. A host with no API chat mode can set `byokRuntime.keySaved` so the API row reads "Key saved". The gap trailer may carry a note: `JINI GAP: <text>`.

- Add a display-only note tool, structured host port and replayable chat part.

- In the command palette a row without a second line now centres its name with its kind label, and the search box sits inset with its text lined up with the rows.

- Keep Spanish translations out of the English settings fallback.

- The built-in row on the external MCP page is drawn like the server rows: it uses the class names the shared stylesheet styles, and its name and badge are spaced apart. A host rule written against the old unprefixed names needs the `jini-ui-` prefix.

- Include the draft or scan name in accessible button labels and distinguish repeated rows by position.

- Make key cards shorter and easier to use: the "Get a key" address is a real link to the page that makes the key, repeated CLI and provider rows are gone, and an empty status line no longer leaves a gap under the buttons. Card details accept `format: 'link'`, and provider keys accept `helpKind: 'docs'` when only documentation is known.

- Allow development hosts to control StrictMode in mountRecoveringRenderer.

- Expose retry and last good data for resource status and chat permissions.

- Share keyboard handling across preview tabs and the tab strip and allow menu hooks to be supplied by the host.

- Open shared menus from the keyboard, move between choices, restore focus on close and link preview tabs to their panel.

- Apply shared redaction to the API key form's status text and to provider tool loop run events.

- Keep accepted-run notifications separate from dispatch and preserve optional sidebar settings in the preview shell.

- Reduce the cost of checking production import boundaries by reading static module records and reusing decoded specifiers.

## 0.7.68

- The simple key form's saved line now reads "Key saved for X · model" when a model is chosen, not "Connected to X · model". A stored key is not tested when the page loads, so "Connected" could be wrong for a key that has since been revoked; the line only says what is stored.

- `ExecutionTab` takes an optional `simpleKeyConnect` prop: one API key box and a Connect button on top, with the provider rows, Base URL, Max tokens and both footers moved under a closed Advanced section. The provider is read from the key's start and always shown (and changeable) before anything is sent; a start that several services share, or an unknown one, asks the person to pick. Connect lists the provider's models, tests the key with the first one, and saves it only after the test passes, through the host's existing Save key and Save settings. A failed Connect says what went wrong and keeps the typed key. Pass `removeKey` to offer Remove key with a confirm step. Without the prop the tab renders as before. Also exports `recognizeKeyProvider`, `SimpleKeyConnect` and `SimpleKeyConnectHost`. A key that is saved with no model chosen reads "Key saved for X · no model chosen", not "Connected": nothing has been tested yet. `ExecutionTab` also takes an optional `localCliFooter`, shown under the detected agents on the Local CLI side only (not on the API key side, whichever mode is saved). Before Connect, a saved address other than the provider's own default is named ("Sends to …"), and a provider picked by hand that differs from the key's start says where the key will go. On narrow screens the segmented buttons (`.jini-seg-btn`) keep their labels centred.

## 0.7.66

- The chat's runtime menu no longer shows a dead "Use API · BYOK — not configured" row. `ChatPane` takes an optional `onConfigureApi`; while API mode is unavailable the row reads "Set up", is clickable, closes the menu and calls it, and leaves the execution mode alone. Without the prop the row stays disabled as before, and once API mode is available it switches modes as before. `KitChatPaneProps` gains the prop. The admin assistant dock passes it and opens Settings > AI agent with `view=api-key` next to `tab=execution`. `ExecutionTab` takes an optional `apiKeyFirst` and, when it is set, shows the API key side with the key form even while the saved mode is Local CLI; arriving saves nothing. A click on either side of the switch, the highlighted "API key" side included, saves that mode as before and ends the view; an optional `onModeSwitchClick` tells the host about that click, and only that click. The settings screen drops the `view` value from the address (replace, not push) once the AI agent panel shows, so Back and a reload open the tab the normal way, and an unknown value is ignored. A key saved while the saved mode is Local CLI (only possible from that view, and not after a click on the switch) also makes API the mode; a failed save changes nothing.

- Saving execution settings clears the stored token limit only when the person cleared the field. A form that never held the limit, including after switching provider, leaves it as stored.

## 0.7.65

- Clearing the max-tokens limit in model settings now saves `maxTokens: null`, which the execution-credential route accepts and passes to the host writer. Hosts must clear the stored limit on `null` and leave it alone only when the field is omitted.

## 0.7.64

- Previews built by `buildSrcDoc` no longer throw when the previewed app calls `history.pushState` or `history.replaceState` with a URL. In the sandboxed frame, an in-memory history takes over after the native call refuses; fragment routes are mirrored into `location.hash`, but `location.pathname` and `location.search` still cannot change.

## 0.7.63

- Add optional host hooks. Without them the markup is unchanged.

  - `ResourceMonitorDialog`: `total`, `notes`, `title` (also the accessible name) and `dataAttributes`.
  - `FileTile` and `FolderTile`: `title` and `dataAttributes`; `FileTile` also takes a decorative `previewSrc`.
  - `ToolItem.dialog`: a dialog drawn beside the toolbar, so it and its typed text survive the tool moving in or out of "More tools".

## 0.7.62

- Fix approval cards staying short and hiding rows in a frame that sizes itself to the card. Cards with a details disclosure now include the rows in their scrolling pane in each size report, so the frame grows and shrinks with the card. A host height ceiling still scrolls the details and keeps the buttons visible.

- Approval card rows name arguments in words ("Reply to", "Draft › Body text") instead of raw keys. `approvalFieldLabel` and `approvalPathLabel` are exported from `@jini-ai/core`. A tool's schema titles still take precedence.

- Approval cards label arguments with the schema title or a readable name, never the raw argument name. Core adds `approvalArgumentLabel`.

- A sortable mouse drag no longer stays on screen when its release never reaches the page: `RowMouseSensor` now cancels it when pointer capture is lost first, or on a mouse move with no button held.

- `SortableGroups` waits for a promise returned by `onOrderChange` before announcing the move, and announces a failed save if it rejects. Two translation keys are new: `Could not save the move of {name}.` and `Could not save the order reset.`

## 0.7.59

- A source list row drops its old status message when a refresh or trust change returns none.

## 0.7.58

- The composer keeps a saved model that was typed in by hand or saved as an alias: detection now states `supportsCustomModel` for every agent, and a saved alias resolves to its model. Model lists name two models that share a label by their ids as well.

- The ECharts chart provider draws three more kinds: `funnel`, `heatmap` and `combo` (bars with lines on a second axis, named through `axes.y2`). `chart.spec` refuses data these kinds cannot draw with a specific reason, and other providers leave them to the data table.

- Keep memory controls, consent script paths, observability actions, and user forms usable in narrow admin views.

- The dialog focus trap now returns focus to the opener when a dialog uses `autoFocus`, and when nested dialogs close together.

- A view that cannot load shows its text, and a height-capped view scrolls.

- A run that can not show the native delete approval card is still refused, now with a message that says why (`DELETE_APPROVAL_UNAVAILABLE`). A new agent behavior switch, `allowDeleteWithoutApproval` (off by default), lets the user run it one-shot instead; the chat then shows a `native_delete_approval_unsupported` notice. The assistant can change the switch only through the user's confirmation card. A host that builds `AgentBehaviorSettings` itself must add the new key.

- Reserve space above preview content for the fullscreen control and give Close the same minimum size.

- Support host-owned Canvas root IDs and expose a custom view store and tools that validate separate approved bindings and preserve approvals during revision-checked rebases.

- A source card now shows its status message, so a refused enable switch and a connection check say why.

- mcp-ui cards: the `partial` status (declined and expired approvals) and the required-field marker are now painted with text colours instead of the fill accent, so they stay readable when a host's accent is light.

- Translate the toast dismiss label in every shipped settings locale.

## 0.7.51

- The execution settings show the local CLI scope sentence once. The Local CLI tab now has a short fixed caption, "Use a code-agent CLI", and `localCliScopeLabel` appears only above the agent list.

- `useFileTree`: an arrow key no longer leaves keyboard focus on the old row when the list had just refreshed. A pending focus move is dropped if its row disappears, and focus is not pulled back into the tree once it has moved elsewhere.

- Load the MCP renderer when a view opens and provide a retry if the renderer fails to load.

- MCP UI: an `initializedTimeoutMs` that is not finite, such as `Infinity`, now sets no limit on loading the view renderer or on the handshake. Before, it ended both at once. The renderer library's own fixed 10 s wait for the sandbox proxy page to report ready still applies; this setting cannot lift it.

- When the view renderer cannot be loaded, the card now shows the reason, reports it through `onEvent`, gives up after `initializedTimeoutMs` if the load never finishes, and says to reload the page after a repeated failure. Cards no longer flash "Loading…" once the renderer is loaded.

- MCP UI: an `initializedTimeoutMs` above 2147483647, the longest delay a timer holds, now sets no limit. Before, the timer overflowed and reported a time-out at once.

- Add `@jini-ai/observability/browser`: `recordPage` records page load, views, long tasks, window errors and, once per page view, first and largest content paint, first byte, interaction delay and layout shift. `createBrowserObservabilityPort` now has `record` for that paint signal. `createPageTimings` in `@jini-ai/ui` is deprecated in favour of the new entry and still works.

- In a narrow settings dialog, the caption of an execution mode button now sits on its own line when it does not fit beside the title, instead of being cut to single letters.

## 0.7.50

- `toolApprovalConfirmation` takes an optional second argument, `{ detailsAreComplete: true }`, for hosts whose own rows already cover the arguments. It drops the "Not shown above" row; the full input stays under the raw view, and long text left out of the rows is still shown. The default is unchanged.

- Display the Coming Soon panel’s status as a badge alongside its note.

- `ByokProviderForm` accepts `showMaxTokensField={false}` for a host whose save cannot carry a token cap, so the card no longer takes a value it would drop. Default unchanged.

- Allow chart columns to declare date, currency, percent, or plain number meanings and how missing data is drawn. These meanings format axes, tooltips, and table values consistently.

- `ExecutionTab` takes an optional `byokTabLabel` to rename its "API key" tab without renaming the key field inside it. The default is unchanged.

- The buttons on a failed turn (Retry turn, Continue queue, Copy details, Switch agent) have their own `jini-` classes and a quiet, icon-height style, so they no longer take the host's filled button look.

- `McpUiHost` marks its wrapper `data-mcpui-capped` while `maxHeight` cuts the View's reported height, and the assistant dock now offers "Show in modal" for such a surface.

- Use the theme’s accent text color for accented labels and icons so they remain legible in dark themes.

- `RecurringSchedulePicker` accepts a hook without `close`, `setOnceAt` or `setCronExpression`, which is what it already supported at run time. It can now be passed to a screen whose hook type leaves them out without a cast.

- When no CLI is detected, show the installable agents without a disclosure button.

## 0.7.49

- Format fractional chart values as percentages on axes, labels, and tooltips with an optional percent style.

- Use the host’s CLI detection wording in the execution mode selector, with a neutral default.

- Give compact agent cards equal heights in grids without expanded settings.

- Show a visible keyboard focus ring on labelled post, collection entry, widget, and menu editor fields.

- `ExecutionTab` loads its model list by itself again for a host that does not pass `credentialRead`. Waiting for the initial credential read and for a required key now happens only when that prop is forwarded, and `useExecutionCredential`'s `canDiscoverModels` is once more `false` only for a stored key that belongs to another endpoint.

- Return focus to a nearby control after a dialog closes when its opener is gone.

- Allow custom content in the header actions menu trigger and item buttons.

- Show and edit once and cron schedules in routine forms while keeping the default picker focused on recurring schedules.

- The schedule picker no longer offers a Once or Cron tab to a picker hook that has no setter for it, and a routine binding without `allowOnceAndCron` hands on none. A saved once or cron schedule is still named on the trigger.

- The custom accent color picker has a pencil icon and a tooltip, so it no longer looks like a second copy of a swatch.

- Saved connections show the chosen option's name instead of its stored code, a failed request to a hosted MCP server says so in plain words with the underlying cause, and the "not loaded" line reads correctly for one tool and no longer lists "*" as a tool.

- The "saved" and error lines of the execution credential form now clear when the provider or endpoint changes.

- Closing an Agent Plugin's memory dialog with unsaved text now asks before discarding it (close button, backdrop and Escape). A host that passes its own memory hook returns `dirty` to get the prompt. The preview modal no longer reacts to Escape pressed inside a dialog stacked on top of it.

- Use theme tokens for settings font weights and the select chevron colour. A host changes the chevron colour with `--jini-ui-control-chevron-color`.

- The source list now says why a load, removal or update failed: a host API error or a recognised refusal shows its own text, with its error id when there is one. Any other error keeps the generic sentence.

- Translate the toast dismiss button and accessible label.

- Wait for the saved credential check before listing models in Execution settings. When the provider requires a key and none is available, leave discovery idle.

## 0.7.48

- Confirm dialogs for plugins and collection lifecycle actions put Cancel first and the action last, at the end of the row, like the shared confirm dialog. The notification sound and desktop settings show a switch instead of a grey On/Off text button.

- Plainer admin screens. The authentication intro and provider tabs say what signing in looks like today instead of developer notes. The form editor's provider and spam-protection notes are plain, translated and spaced. The own-key form no longer shows a red error before a key has been entered. Cookie consent lists a repeated finding once, with each file it was found in. A form submission shows the answers first and keeps its schema hash under "Technical details".

- A source list now says when a removal was refused, instead of leaving the card in place with no message.

- One-colour `AgentIcon` marks draw with no stylesheet: the mask's size, repeat and `currentColor` paint are now inline with the mask image. Recolour them with `color`.

- Use vertical resizing for a bottom pane with a saved height, drag and keyboard controls, and accessible separator props. Side-by-side panes keep their existing defaults.

- Chart specs take `format.precision` (and `axes.*.format.precision`), the most fraction digits a chart label shows. With `notation` set too, a donut's centre total reads like its legend and tooltip. The data table still shows exact values.

- Charts (Recharts and ECharts) have fourteen series colors instead of six. The first six are unchanged. New host tokens `--jini-chart-7` to `--jini-chart-14` have light and dark defaults. From the fifteenth series the colors repeat with a second cue: a dash pattern, plus a marker shape on lines and points. A host that overrides only `--jini-chart-1` to `-6` gets Jini's defaults for the new slots.

- CommandPalette keeps focus in its search input: a click on the footer or an empty part of the panel no longer stops Escape and the arrow keys working, and Tab no longer moves focus out of the open dialog.

- CommandPalette is now usable with a screen reader and has a stylesheet. The dialog and result list are named (new optional `label` prop, translated "Command palette" by default), the search input is a `combobox` whose `aria-activedescendant` follows the arrow keys, and the "no matches" message is a status outside the list. New optional stylesheet `@jini-ai/ui/styles/command-palette.css`. Host tests that find the search input by the `textbox` role need `combobox`.

- Show and announce the save status next to custom instructions, using the result of the settings write.

- Add optional context folding and unified row ordering to file diffs.

- Themes can give the admin shell a frame: a picture behind the page, frosted panels, a pill navigation and a separate top bar. A theme's `manifest.json` may list `backdrop` pictures (light and dark) and a `layout`; theme CSS has new optional frame tokens; `themeLook` and `applyThemeLook` mark the root element, and `@jini-ai/theming/shell.css` draws the frame. `@jini-ai/theming/glass` is an opt-in Glass theme: `createGlassTheme` takes the host's own pictures, and without them the page is a soft gradient. `service.backdrop` answers for built-in themes too. A theme layered on a built-in keeps its pictures and layout unless it brings its own, and removing the active theme returns to that built-in instead of the default. Themes that use none of this look as before. The toggle thumb, search field, interactive-surface background, composer fade, popover, code toolbar and embedded widget code block now read tokens that default to their previous colours.

- Allow hosts to select the syntax highlighting color scheme per call.

- Show readable email body text alongside the HTML source in approval cards, including summaries supplied by the host.

- Localize queue recovery actions, publishing history labels, and run completion notifications.

- Translate widget choices, file and instructions save errors, and the username length hint.

- Measure page loads in the browser: `createPageTimings` records the first load, in-app page changes and long tasks, and `usePageTiming` times a React page until its content is ready.

- `usePageTiming` and `startView` accept an optional `navigatedAt` (the navigation's `event.timeStamp`), so a page change can be timed from the click instead of from route commit. A new `navigatedAt` also starts a new view when the route pattern is unchanged (`/items/1` to `/items/2`); without it, that move is not timed separately.

- Update HTML parsing and serialization to parse5 8.1.1.

- Update code editor syntax colors when the document color scheme changes.

- Show full recipients and subjects with scrollable, expandable message text on approval cards. Keep the redacted input available for review.

- A rendered visual is reported as drawn only when the renderer says so. Silence is no longer success.

  - The one-shot render tool now returns `renderStatus`: `drawn` or `table` (both `rendered: true`), `failed` (`rendered: false`), or `unconfirmed` as `{ delivered: true, renderStatus: 'unconfirmed' }` with no `rendered` field. The `confirmation` field is gone.
  - A surface asks for a receipt with `surfaceProperties.renderReceipt`; `A2uiSurfaceCard` answers with the reserved action `jini.surfaceMounted`. Surface content may not use that name.

  What hosts must change:

  - Branch on `renderStatus` instead of `!rendered`, which is also true for `unconfirmed`.
  - Bind `ChartDrawReportContext.Provider` (`@jini-ai/ui/charts/react`) as `surfaces.interactiveUi.DrawReportProvider` for `@jini-ai/chat`. Without it, a surface with registry components such as charts stays `unconfirmed`, because the card cannot tell a drawn chart from its data table.
  - Deliver the `jini.surfaceMounted` action to the actions route. Never turn it into a chat message.
  - A custom surface renderer stays `unconfirmed` until it sends the receipt (`buildRenderReceiptMessage`).

- Hosts can use the saved sound and browser notification preferences to announce successful or failed runs once. Previously finished and canceled runs stay silent.

- A failed save in the media providers tabs (`@jini-ai/ui` and `@jini-ai/admin`) now shows the reason after the label, and so does a failed load, scan or save in the project locations tab. Saving settings for a media provider that has no stored key is still refused, and the message now names the provider and says it needs a key.

- Add a shared code editor with a syntax highlighting layer, line numbers, read-only mode and line navigation. Import `@jini-ai/ui/styles/code-editor.css` with the component and pass a language and highlighter to enable syntax colors.

- Default stylesheets for `Toast` (`@jini-ai/ui/styles/toast.css`) and `ResourceTable` (`@jini-ai/ui/styles/resource-table.css`). Both are opt-in imports and every rule is at zero specificity, so a host's existing rules keep winning.

- Exported the icon font file as `@jini-ai/ui/remixicon.woff2`, next to `remixicon.css`.

- Show a removal failure when the source storage request rejects.

- `FileDropzone` takes `pickerRef` so a host button can open the file dialog (`FileDropzonePicker`). A tab with a tag now gets a spaced accessible name. Two Chinese key warnings use a full-width comma, and an unused library-screen string is gone.

- Stylesheets no longer read CSS variables that nothing defines.

  - `@jini-ai/ui` `variables.css`: material roles (panel, overlay, control, border width) now have values without a theme loaded.
  - `@jini-ai/office`: sizes, fills, weights and selected/danger states in the PDF, Docs, Notes and Stickies stylesheets have fallbacks. The slide dialog scrim uses `--jini-overlay-bg` (it used the blur filter as a background, so there was no scrim).
  - `@jini-ai/admin` `themes/default/admin.css`: defines the `--jini-admin-*` names its screens and shell read, at zero specificity, so a host's own values still win.

## 0.7.47

- The remaining admin screens that fail to load now say what failed, show the server's reason and offer Try again (Plugins, Taxonomy, Menus, the menu editor, Analytics, the Database timeline, the visitor assistant's saved settings and cookie consent readiness). Email reads that had no Retry button now have one, and a refused read shows the server's code. `useCursorPages` has a new optional `reload` that reads the first page again.

- A CLI rescan in Settings or in the chat dock now reaches the other one, and other open tabs, at once. Before, the dock's model picker could keep its old list for up to 15 minutes.

- Date cells in admin list tables carry a `date-cell` class, and `@jini-ai/ui/styles/admin.css` keeps them on one line.

- `KitErrorBoundary` takes a `resetKey`: changing it clears a boundary that has failed and leaves healthy children mounted.

- Ship styles for `HeaderActionsMenu` as `@jini-ai/ui/styles/header-actions-menu.css`. Host rules for the same classes still win.

- LoadFailureNotice takes an optional `detail`, the server's own reason, shown under the message in the same alert.

- Fallback logo initials now cut by whole visible characters, so a name starting with an emoji no longer shows half a character.

- AI agent settings: the mode switch now says "API key" instead of "BYOK", and a command-line tool that is not installed offers an Install link when it has one.

- Placeholder text and the info icon now use the muted text colour: at least 5.27:1 in light and 7.4:1 in dark with the default tokens.

- Saving an API key also sends its protocol, provider and base URL, so a first key is stored with a provider and models can be listed.

- Editing a source keeps the editor open and shows the reason when the save is refused, and the fields follow the draft (choosing an HTTP transport for an MCP server now shows its URL). The source list's update call resolves whether the save was stored and why not; the item card accepts fieldSpecsForDraft, and a port reports a refused write with updateError on the item it resolves.

- Approval cards no longer hide multi-line message text. Plain text is shown with its line breaks; a long value says how many more characters are behind Show more; only CSS, HTML, JSON and declared code stay closed, under their kind, line count and length.

- Approval cards show what is being approved. Without host details every argument is an open row (up to 12, then "N more fields" next to Details). With host details, long text they left out is added and other missing arguments are named. Values under secret-like names are replaced by their length, HTML messages show their text above the source, and only text that is entirely CSS rules is treated as CSS.

- Head a chart table's category column with the x-axis label when the chart has one.

- Stop saying no MCP servers are configured when the list failed to load.

- Draw info tip icons, tab counts, tab tags and tab group labels in the readable muted color.

- New `LoadFailureNotice` in `@jini-ai/ui/panel-kit`: a "could not load, try again" notice with an optional reference to copy, a busy state that keeps keyboard focus, page and inline sizes, and host-supplied words. Styles in `@jini-ai/ui/load-failure.css`.

- `SiteCard` takes `picture`, the host's own content for the picture tile or placeholder. Without it the card looks as before.

- The add-source form has readable placeholders on a dark theme, and its secret multi-line field is as wide as the others.

- A source card keeps its name visible on a narrow screen when it has a trust badge; the actions wrap below.

## 0.7.46

- Dragging a slide shows its thumbnail under the pointer. `SortableGroups` takes an optional `renderPreview`.

- Slides can be dragged into a new order in the packaged Slides page. Hosts using `@jini-ai/office` directly can supply the new optional `SlideSorter` port, and `useDeckEditor` has `moveSlideTo`. `SortableGroups` accepts `menu={false}` and an `overlayContainer`.

## 0.7.45

- Add `build-identity` entry points so a host can warn a person whose open tab runs older code than the server: an uncached route in `@jini-ai/http-kit/build-identity`, and `StaleBuildNotice` / `useBuildIdentity` in `@jini-ai/ui/build-identity`.

## 0.7.44

- `CodeWithLines` highlights syntax when given `language` and `highlighter` (for example `createCodeHighlighter()` from `@jini-ai/ui/renderers`). Without both it renders plain text as before.

- Route diagnostics through the shared logger so the log-safety ratchet passes. The `routine-wake-reconcile-failed` log entry now reports the error's class and code instead of its message; the `onError` callback still receives the original error.

- A tab whose build was replaced is no longer reloaded automatically. The view shows the failed import and a Reload button, also for Vite's "Unable to preload CSS" error and for lazy views under a plain `KitErrorBoundary`. `tryReloadStaleChunk` is deprecated and refuses to reload a hidden page.

- Document and test KitErrorBoundary retries with a fresh lazy import and document reload for stale chunks.
- Apply the shared reload guard to the optional syntax highlighter import.
- Support guarded stale-chunk reloads and actionable import errors in the standard kit error boundary.

## 0.7.23

- Export FileTree and useFileTree for lists of file paths, with keyboard navigation, file icons and full path tooltips. Import @jini-ai/ui/styles/file-tree.css for default styling. The plugin viewer accepts a host-bound FileTree through AdminKit.fileTree and retains the existing viewer for older kits.

## 0.7.22

- Fix the charts data-table fallback staying visible beside a mounted chart: `.jini-ui-data-table-frame` and the pagination bar now honour the `hidden` attribute.

## 0.7.21

- Document that hosts must load `plugin-layers.css` first and declare its `@layer` order before any other `@layer`, so a host `overrides` layer is not sorted below `jini-plugin`. No API changes.

## 0.7.20

- Share one dashboard table style across `native.data-table`, `shadcn.data-table`, the chart data-table fallback and markdown tables, with an optional `totals` row.
- Forward the reasoning default in picker projections.

- Install Radix primitives with UI so hosts can use adapters with different Radix versions. React and React DOM remain peers.
- Require Zod `^4.6.6` as an opt-in peer for A2UI, interactive manifests and chart entries that share `zod/v3` schemas with the host. The default UI entry does not require that peer.

- UI installs `class-variance-authority`, `clsx`, `tailwind-merge`, and `parse5`. Hosts no longer install these libraries separately for the styled controls, schema, or artifact renderer.

## 0.7.19

- Export the plugin UI cascade layer order through the theme and core entry points and ship the optional layer declaration stylesheet.

## 0.7.6

### Changes

- Improve recovery from renderer and chart failures and add watched-draft recovery.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add host-injected desktop hooks, provider-specific media ports, and command-palette focus restoration.
- Preserve omitted media providers and use consistent prefixed tab-bar and row-menu classes.

## 0.7.2

### Patch Changes

- @jini-ai/agentic@0.7.2
- @jini-ai/core@0.7.2
- @jini-ai/platform@0.7.2
- @jini-ai/ui-kit@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1
  - @jini-ai/agentic@0.7.1
  - @jini-ai/platform@0.7.1
  - @jini-ai/ui-kit@0.7.1

## 0.7.0

### Minor Changes

- 1cf0306: Expose host-wired credential card builders, credential-save routing and card metadata operations, and provider-status tools. Hosts supply app identity, reviewed tool metadata, permission names, validation errors and public-field policy.

### Patch Changes

- 39cf677: New entry `@jini-ai/ui/mcp-ui/cards` exports `mcpUiCards`, the five card builders as one object checked with `satisfies SurfaceCardsPort<UIResource>`.
- 699b478: Expose six type-only contract areas in core and retain existing type exports. Reconcile card contracts with the complete UI presentation shapes so hosts can wire package objects without cross-package type imports.
- Updated dependencies [8fe045b]
- Updated dependencies [c393010]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0
  - @jini-ai/platform@0.7.0
  - @jini-ai/agentic@0.7.0
  - @jini-ai/ui-kit@0.7.0

## 0.6.23

- Security hardening.

# @jini-ai/ui

## 0.6.22

- `ErrorNotice` in panel-kit: plain words plus Copy details.

## 0.6.19

- A `<provider>.<kind>-chart` entry from `createChartInteractiveRegistry` now draws with the provider it advertises. Components were cached by chart kind only, so with another enabled provider as the site default, `plugin.echarts.bar-chart` could render through that default. The legacy `recharts.*` aliases and `chart.spec` keep generic selection.
- `@jini-ai/ui/charts` adds `chartCatalogManifests({ providers }, { siteProvider })`, the one headless owner of chart catalog entries: per-provider `<provider>.<kind>-chart` entries (now described), the legacy `recharts.*` entries with unchanged ids, schemas and descriptions, and a stable `chart.spec` entry (`{ spec }`, any kind, one or more series; `chartSpecPropsSchema` rejects empty series or data, rows missing a series or category, and non-numeric series values). `chart.spec` is listed with zero providers and then renders the data table.
- `createChartInteractiveRegistry` now attaches components to exactly those manifests. The unadvertised `core.table.<kind>-chart` fallback ids are gone; the legacy `recharts.*` ids report `core.table` when no provider draws their kind.
- `DEFAULT_INTERACTIVE_UI_REGISTRY` now also holds `chart.spec` (after the legacy chart ids), so a host with no chart provider snapshot still renders a saved `chart.spec` surface as the data table. `ALL_MANIFESTS` is unchanged.

## Unreleased (0.6.18)

- Redact sketch export and rich-text editor callback exception diagnostics without Node-only imports.

## 0.6.17

### Patch Changes

- Add localized folder-chip strings.
- Handle npm 12 pack JSON through the shared parser in publication-hygiene tests.

## 0.6.16

### Minor Changes

- Remove the GitHub Copilot CLI agent: its def, `createCopilotStreamHandler`/`CopilotStreamEvent`,
  account model discovery and the `@github/copilot-sdk` optional peer, the MCP installer's `copilot`
  slug, and its icon. A saved `copilot` agent id no longer resolves (`getAgentDef` returns `null`).
  CopilotKit/AG-UI is unrelated and unchanged.

  Drop peers no runtime entry loads: `express` from core and http-kit (type-only imports; type
  consumers keep `@types/express`), `vue` from ui-kit, `react-dom` from vibecoding.

## 0.6.13

### Patch Changes

- 0728914: Engine guard clean-up (`pnpm guard` 106 -> 0): layer, subpath-isolation and module-state findings fixed by moving
  shared contracts to their owners instead of reaching across domains. Additive public API: `@jini-ai/core/filesystem`
  (guarded-reader contracts), `useFetchQueryScope` from `@jini-ai/ui` fetch-query (per-provider query scope),
  `@jini-ai/chat/react` re-exports of the accepted-input, run-state and agent-plugin chat-state helpers. The Claude
  filesystem probe cache in `@jini-ai/agent-runtime` is instance-owned. No behaviour change intended; host-facing
  breaks are listed in `owner-store-to-server` and `guard-host-ports`.
- 0a2b903: Share accessible eye toggles across React credential fields, including multiline question answers,
  CLI overrides, provider keys, login, new users, password resets, and source configuration. Preserve
  autofill protection, translated toggle names, agent handles, and secret-answer redaction. Hidden
  source environment blocks keep names visible and stored values masked until explicitly revealed.

  Chat and user-management require `@jini-ai/ui ^0.5.7` for the new `SecretInput` and `SecretTextarea`
  exports. Release UI 0.5.7 (or adjust those peer floors to the actual release containing these exports)
  with these consumers; older UI versions cannot satisfy their imports. Hosts supply `.jini-secret`,
  `.jini-secret-toggle`, and `.jini-secret--multiline` visual rules.

- 01de8c4: Allow the built-in fetch-query provider to accept core clock and scheduler ports while retaining existing timing defaults and provider-scoped cleanup.
- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [6ecbdb2]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13

## 0.6.12

### Patch Changes

- @jini-ai/core@0.6.12

## 0.6.11

### Patch Changes

- Style variables no longer reference the deleted payments and charts packages.
- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11

## 0.6.10

### Patch Changes

- 72ea04d: Folded `@jini-ai/renderers-react` into `@jini-ai/ui` as an independently-importable, tree-shakeable
  `./renderers` subpath, and retired the package.

  Real (non-comment) imports of `@jini-ai/renderers-react` anywhere in the repo were exactly 3 files,
  2 symbols, all inside `@jini-ai/ui`'s own `features/html-viewer` — `openSandboxedPreviewInNewTab`
  and `useSandboxBridge`. `@jini-ai/ui` was already the package's only real consumer, so a standalone
  package bought nothing, the same reasoning that folded `@jini-ai/ui-core` into `./core` and
  `@jini-ai/composio` into `@jini-ai/admin`. The whole `src/**` tree (registry, renderers, srcDoc
  host, annotation-canvas, preview-modal-shell, i18n) moves to `packages/ui/src/renderers/` as one
  `git mv`, unchanged in shape; `html-viewer`'s two consumers switch from the package-qualified
  import to a relative one, since they're now in the same package.

  **The `@jini-ai/renderers-react → @jini-ai/chat` dependency was dropped first, before the move,
  not after.** `registry.ts` imported `ArtifactManifest`/`inferLegacyManifest` from `@jini-ai/chat`,
  and `types.ts` re-exported five manifest types from there. `@jini-ai/chat` already depends on
  `@jini-ai/ui`, so folding renderers-react into `ui` unchanged would have created a real `ui ↔ chat`
  package cycle. The five manifest types (`ArtifactManifest`, `ArtifactKind`, `ArtifactRendererId`,
  `ArtifactExportKind`, `ArtifactStatus`) are now defined locally in `types.ts`, copied verbatim from
  `@jini-ai/chat`'s `src/core/util/types.ts` — a small duplicated-type cost, accepted because a
  renderer package must not depend on a chat package.

  **`resolveArtifactManifest` no longer infers a legacy manifest from a file's name/extension** — a
  real, disclosed API behavior change. It now returns `file.manifest ?? null`. Manifest inference
  (guessing kind/renderer from `.md`/`.html`/`.svg`/`.tsx`, etc.) is a caller concern that depends on
  a product's own naming conventions, not something a generic renderer registry should do on a
  caller's behalf; a caller that still wants that inference should resolve a manifest for the file
  itself (see `@jini-ai/chat`'s `inferLegacyManifest`) before handing it to this registry. Verified
  zero external callers of `RendererRegistry`/`resolveArtifactManifest`/`createDefaultRendererRegistry`
  anywhere in Jini or the first host before making this change — `@jini-ai/chat`'s own `RendererRegistry` is an
  unrelated, locally-defined class in `artifact-types.ts`, and `@jini-ai/artifacts`' own
  `resolveArtifactManifest` is an unrelated 3-argument function; both are same-name coincidences, not
  real dependents. The four bundled renderers (`HtmlRenderer`, `MarkdownRenderer`, `SvgRenderer`,
  `ReactComponentRenderer`) gate `canRender` on a resolvable manifest before falling back to any
  `file.kind`/extension heuristic of their own, so this ripples into every test that exercised
  default-registry routing via a bare file name with no explicit `manifest` — all updated to attach
  one, with the extension-inference-specific assertions flipped to assert the removed behavior no
  longer fires. No test was weakened or deleted: every changed assertion now tests the new,
  documented contract, or restores a manifest to keep testing what it always meant to test.

  **`@jini-ai/renderers-react` is retired, not versioned forward.** It was published (0.1.2), and
  `packages/renderers-react` is deleted from this workspace. Deleting the source does not unpublish
  anything, so whoever runs the next release should follow up with:

  ```
  npm deprecate @jini-ai/renderers-react "Merged into @jini-ai/ui; import from '@jini-ai/ui/renderers' instead."
  ```

  `@jini-ai/chat`'s dead `@jini-ai/renderers-react` dependency (declared, never imported — its own
  `react/artifact-types.ts` defines a local placeholder registry instead, per its
  `TODO(renderers-react)` header, left untouched here as out of scope) is removed from its
  `package.json`, hence the accompanying patch bump.

- 4082999: Folded `@jini-ai/ui-core` into `@jini-ai/ui` as an independently-importable `./core` subpath.

  `ui-core` was never a standalone concern — it was always the framework-free half (types, decision
  rules, catalogs, host port contracts; no React, no DOM) of `@jini-ai/ui`'s own features, published
  separately only because that pairing was undiscoverable without reading both trees side by side.
  All 13 `ui-core` features move to their same-named `@jini-ai/ui` feature directory, alongside the
  React half they were always paired with; `@jini-ai/ui/core` (`src/core.ts`) is the new entry point
  that re-exports exactly what `@jini-ai/ui-core`'s own root barrel did. `react`/`react-dom` move
  from required to optional peer dependencies (`peerDependenciesMeta`, matching `@jini-ai/admin`'s
  existing `./core`/`./browser` split) so `./core` stays importable without installing React. The
  no-DOM guard `ui-core`'s own `vitest.config.ts` provided by never configuring a `jsdom` environment
  is now enforced by `environmentMatchGlobs` over the (unchanged) centralized `src/__tests__/`
  subtree that used to be `ui-core`'s whole test suite, so a DOM-dependent test landing there still
  fails loudly instead of silently inheriting this package's `jsdom` default.

  **`@jini-ai/ui-core` is retired, not versioned forward.** `packages/ui-core` is deleted from this
  workspace; nothing else in it depended on the package name directly (only on `@jini-ai/ui`, which
  already re-exported everything ui-core had). It had no confirmed external consumers, so a
  deprecation-stub package was judged not worth the ongoing maintenance of keeping a zombie package
  alive and published indefinitely for a name nothing currently needs. It was still published
  (`0.1.2`, `publishConfig.access: public`), so it is not silently orphaned: whoever runs the next
  release should follow up with `npm deprecate @jini-ai/ui-core "Merged into @jini-ai/ui; import from
'@jini-ai/ui/core' instead."` against the npm registry.

- 82ed2d3: Remove private fetch-query shims and point deprecated public type re-exports directly at core. Memory wired hooks require MemoryPortsProvider; deprecated REST/demo singletons remain explicit compatibility bindings pending a breaking-release removal.
- ea8d883: Remove obsolete fetch-query build shims and replace prose checks with runtime and type contract coverage.
- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10

## 0.5.6 — 2026-10-22

- 2026-10-22: MCP-UI question cards follow dark hosts, optional useCachedLoader fetch, trust options, html-editor fallbacks removed, coverage.

## 0.5.5 — 2026-10-16

- `admin-widgets` Select paints group headings and per-option badges (dc770a41) and is pane-aware; image fields name the file (bc1dbf0d).
- The preview modal's default exit-fullscreen icon draws inward arrows (ef161bf1).
- `execution`: the Claude Code model picker lists each model once, by name (4b3b894b, 0ae46113).

## 0.5.4 — 2026-10-15

- `TabBar` re-scrolls the active tab into view once web fonts are ready (06931dfe): fonts that widen tabs after the first measurement no longer leave a deep-linked tab cut off at the strip edge.

## 0.5.3 — 2026-10-14

- New `./preview-modal-shell` subpath exporting `PreviewModalShell` without the whole `./renderers` barrel (Markdown, artifact views, annotation canvas); it still includes its sandboxed HTML renderer and parser (ec060014).

## 0.5.2 — 2026-10-13

- MCP-UI surfaces follow the host's live theme (da019dde): `McpUiHost` reads the host's resolved `--jini-*` theme where a card mounts and writes it into Jini-built surface documents as a `:root` rule after the token block; a MutationObserver re-themes cards already on screen when the theme or accent changes. Third-party Views are not rewritten. Builder token overrides render as `:root:root`, so a card that sets its own tokens keeps them. New `--jini-mcpui-accent-ink` token (host `--jini-primary-ink`) for primary button text.
- Rides along, no API change: interactive-ui/charts shared code declared as isolation-shared metadata instead of a file move (28e84348 moved it, bc2945ee reverted the move); html-editor lookup sets are `ReadonlySet` (27965ef0); comment scrubs (8e508fb6).

## 0.5.1 — 2026-10-13

- Phone layout fixes. Media provider cards put one field per line on phones and keep the fields plus Clear on one row on wider screens (was a three-column grid that squeezed inputs to a few characters). The snippet block's Copy button no longer covers the command: phones start the code below it, wider screens reserve its width. `TabBar` scrolls a sideways-scrolling strip so the active tab is fully visible (only the strip scrolls, never the page).
- HTML viewer imports `renderers/new-tab-preview` and `renderers/sandbox-bridge` directly instead of the renderer barrel (no Markdown renderers or srcdoc assembly in its closure).
- New universal `./i18n` subpath re-exporting `interpolate` from the existing template-i18n owner.
- TanStack fetch-query adapter: replacement writes win at TanStack's save boundary, so an older read that settles after `replace()` can no longer overwrite it (hook data, loaders and `peek()` keep their public types).

## 0.5.0 — 2026-10-13

- Add framework-neutral chart contracts, browser/table and React hosts, provider-defined kinds and legacy chart wire aliases. Extract Recharts implementations and peers into the private browser artifact; chart component export wrappers are removed (no external consumers found).

## 0.4.6 — 2026-10-08

- parse5 optional peer widened to `^7.3.0 || ^8.0.1`: 0.4.5 required ^8 while @jini-ai/cms 0.5.3 requires ^7.3, so hosts with both hit ERESOLVE. The srcdoc builder and html-editor source splice typecheck against parse5 7.

## 0.4.5 — pending release

- Add universal `./mcp-ui/secret-card`: `defineSecretCardTool` owns fail-closed emission, cancellation, blank-secret policy, exact-byte submission and safe save-failure reporting. Specs retain domain validation, copy, dynamic fields, persistence and result projections.
- Inject the daemon's existing `askThenReport` alongside the store; core owns the shared exchange ABI. No daemon or React runtime dependency in this entry.
- Requires core 0.4.2; build and publish the release set before consumer adoption.

## 0.4.4 — 2026-10-06

- Recharts charts paint with host chart tokens `--jini-chart-1..6` / `-grid` / `-axis` / `-cursor` / `-surface` / `-text`, each falling back to a base token; a host that sets no `--jini-chart-N` gets the new warm orange `--jini-chart-default-1..6` palette (light and dark) instead of `--jini-primary`.
- Behavior change: grid and axis use `--jini-border`/`--jini-muted`, no vertical grid lines, bars get a 4px rounded top and 64px max width, lines are 2px, and the tooltip uses theme surface/ink with a soft accent hover band.

## 0.4.3 — 2026-10-05

- MCP-UI resources can carry an answer deadline: `createUIResource`/`buildConfirmationSurface` take `expiresAtMs`, written to `MCP_UI_EXPIRES_AT_META_KEY`; `readExpiresAt` reads it back (undefined when absent or not a finite number).

## 0.4.2 — 2026-10-04

- Internal `@jini-ai/*` dependencies are caret ranges (`workspace:^`) instead of exact pins, so a host on `@jini-ai/agentic` 0.4.1 or on a newer patch resolves a single copy without an override.

## 0.4.1 — 2026-10-04

- `useFocusTrap` returns focus to the element that held it when the trap activated (the dialog's opener) once the trap closes or deactivates, if that element is still in the document.

## 0.4.0 — 2026-10-02

### BREAKING

- Query cache clocks use core and browser fetch is injected. Product theme/process documents are archived; stylesheet exports remain explicit side effects.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## Unreleased

- Publish the browser entry `@jini-ai/ui/tab-strip` with types and ESM output from
  the existing feature barrel, including `TabBar` and `TabBarTab`.

- Align A2UI catalog/clock fixtures and MCP-UI RPC calls with the current agentic API; omit absent optional fetch properties to preserve strict optional-property typing and browser defaults.
- BREAKING: remove the obsolete `A2uiClockPort` type re-export from `/a2ui`; consumers use `Clock` from `@jini-ai/core/primitives`.

- BREAKING: `exportViaHttp` takes `{ exportPath, filenamePrefix }` and optional `{ fetch }`. Browser transports accept native fetch ports and no longer depend on platform; timeout errors now retain native reasons. Add `createMemoryHttpPorts`; neutralize obsolete connector-vendor references.

- Adopt shared kernel contracts and preserve the module rationale in neutral documentation.
- BREAKING: replace package-local clock contracts with core Clock.nowMs().

### UI parity fixes

- Keep replacement writes successful when an older read rejects, including their freshness timestamp.
- Wire A2UI actions to each interactive provider's documented callback; custom registry entries may
  declare an optional `actionProp`. Existing unannotated custom table callbacks remain compatible.
- Re-render A2UI descendants and bound data when the root identity is unchanged; cache stable surface
  snapshots so unrelated notifications do not re-render unchanged surfaces.
- Clarify that parked iframes stay in a mounted container and missing crypto fails on token mint.
- Pass notice handles through the current named agent API and use the declared tab-count font token.
- Restart cached background reads on explicit refresh/invalidation; ignore superseded responses,
  invalidate failed reads, reset initial retry errors, and reject undefined query data.
- Pause offline reads and writes, resume them once online, and refresh stale enabled reads on reconnect.
  Connectivity and opt-in focus events are injectable through `FetchQueryEnvironmentPort` on the provider.
  The ten-second freshness, no automatic failure retries, and focus-disabled defaults are unchanged.

### Integrated entry points

- Publish and declare browser runtimes for `/admin-widgets`, `/panel-kit`, `/fetch-query`,
  and `/admin-widgets.css`; `/core`, `/interactive-ui/manifests` and `/mcp-ui/surfaces` are universal. No new dependencies or version bump.
- Align internal agent handle and A2UI interpreter calls with the current agentic ports.
- Use neutral `data-jini-*` canvas markers for transient editor chrome.

### BREAKING — public ui argument convention

- Shared clipboard, endpoint, SSE, color/accent and wheel helpers now take named required objects.
- Shared font, debounce, stable-handler, dismissal and global-keydown hooks split required and
  optional objects; effect dependencies can be injected as ports. The font asset URL resolver
  now takes `{ projectId, path }`.
- `InteractiveUiRegistry` constructor and lookup/registration methods,
  `buildA2uiCatalogFromRegistry`, and `AssetTreeClipboardPort.copyToClipboard` take object arguments.
- Admin widget helpers, tab keyboard helpers, dictionary/template helpers and panel hooks take
  required objects and separate optional configuration. The dictionary translator returned by
  `createDictionaryTranslator` takes `{ locale, key }`. Panel controllers take `{ action, describeError }`,
  `{ task }`, or `{ generation }`; dirty confirmation accepts `({}, { unsavedBeyondTracked })`.
- Fetch-query hooks split required key/fetch/run dependencies from optional cache configuration.
  Mutation, invalidation and loader replacement take `{ input }`, `{ key }`, and `{ value }`.
- `RendererRegistry` creation/registration and manifest resolution use named objects; optional
  resolution hints move to the second object, including the renderer matching port.
- Canvas chrome attributes change to `data-jini-*`; hosts selecting the old attributes must update.

- Add generic admin widgets with opt-in `@jini-ai/ui/admin-widgets.css`, using the existing
  `--jini-*` tokens with standalone fallbacks. `TabBar` joins the existing `tab-strip` feature
  and shares its tablist shell; existing `TabStrip` exports and behavior remain available.
- Add a panel kit with focus trapping, unsaved-change protection, async actions, serial writes,
  settlement generations, display helpers, and injected dictionary translators. Translation
  and retry classification are supplied by the host; no product dictionaries or API client move.
- Add a React-only fetch-query adapter behind `@jini-ai/ui/fetch-query` and `/panel-kit`,
  preserving the keyed query contract without a new runtime dependency or optional peer.
  All existing exports remain available; the version is reserved for the wave coordinator.

## 0.1.2

### Patch Changes

- Add top-level `main`/`types` fields alongside the existing `exports` map. A consumer on
  TypeScript's classic `moduleResolution: "node"` (node10) — which ignores `package.json#exports`
  entirely — could not resolve this package's types at all (`TS2307: Cannot find module`) even
  after the previous exports-map fix restored `require()` at runtime; type resolution and runtime
  resolution are separate algorithms. Verified against a real external consumer (whose
  tsconfig uses this legacy resolution mode): adding these two fields, with its tsconfig completely
  unchanged, made the error disappear. Also fixes absolute-path `require()` (distinct from a bare
  specifier, which already worked) for the same reason — `main` was previously absent.

  Purely additive: every modern resolver (Node's own runtime `exports` resolution, TypeScript's
  `bundler`/`node16`/`nodenext`) prefers `exports` over `main`/`types` when both are present, so
  this changes nothing for a consumer already on a modern resolver.

- Updated dependencies
  - @jini-ai/renderers-react@0.1.2
  - @jini-ai/agentic@0.1.2

## 0.1.1

### Patch Changes

- Add a `"default"` export condition to every published package's `exports` map — every one of
  them lacked it, which meant `require()` failed with `ERR_PACKAGE_PATH_NOT_EXPORTED` for any
  CommonJS consumer (found via a real external integration attempt; Node needs `require(esm)`
  support, i.e. Node >=22.12, for this to resolve).

  `@jini-ai/agent-runtime`:

  - **New**: `RuntimeBuildOptions.permissionMode` (`'bypass' | 'restricted'`) lets a caller opt a
    run OUT of the auto-approve-every-permission-prompt flag every def with one
    (`bypassPermissions` / `--yolo` / `--dangerously-skip-permissions`) previously pushed
    unconditionally, with no way to turn it off. Omitting it keeps today's default (bypass)
    behavior unchanged.
  - **New**: `ClaudeStreamEvent`, `CopilotStreamEvent`, and `QoderEvent` are now real exported
    discriminated unions instead of `Record<string, unknown>` — a real external consumer guessed a
    nonexistent field name (`event.text` instead of the actual `event.delta`) against the old
    untyped sink and silently lost every streamed token with no compile or runtime error.
  - Fixed a doc/implementation mismatch in `claude-stream.ts`: the module doc claimed `tool_result`
    events carry `{ tool_use_id, content, is_error }`; the actual emitted shape is
    `{ toolUseId, content, isError }`.

  `@jini-ai/daemon`: `AgentExecutorRunInput.permissionMode` forwards the new
  `RuntimeBuildOptions.permissionMode` through to `buildArgs`, so a host can actually reach the new
  opt-out from the daemon's real run-input surface, not just from `@jini-ai/agent-runtime` in
  isolation.

  `@jini-ai/agentic`: `setAtPointer` no longer throws on a malformed (e.g. missing leading `/`)
  `updateDataModel` path — degrades to a no-op like its sibling `getAtPointer`, matching this
  package's own "a bad binding must not crash the renderer" contract. That path is agent-authored
  wire data with no error boundary above it in any host, so the uncaught throw could unmount an
  entire chat UI from ~40 bytes of malformed input.

  `@jini-ai/chat-react`: a local (client-resolved) A2UI button action is no longer a silent no-op —
  `A2uiSurfaceCard` now surfaces the resolved value. New `ExtEventErrorBoundary` confines a
  `kind: 'ext'` event group's renderer to its own card instead of letting a render/effect-phase
  throw from agent-controlled content unmount the whole chat root (there was no error boundary
  anywhere in this package or its hosts before this).

- Updated dependencies
  - @jini-ai/renderers-react@0.1.1
  - @jini-ai/agentic@0.1.1
