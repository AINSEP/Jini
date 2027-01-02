## 0.7.71

- Settings routes: HTTP Kit and CMS now share one resume rule, error table, stream header set and protected-namespace check from `@jini-ai/core/settings`. HTTP Kit's live stream accepts `afterRevision`, sends `settings-resume`, treats an empty `Last-Event-ID` as no position, survives a brief poll failure, and takes an optional `writeFence`. CMS settings routes answer 503 while settings cannot start, and fixed sentences instead of an error's own text. Chat stores: every chat store now prepares messages the same way, through `@jini-ai/core/chat-storage`. The legacy SQLite store gains `createMessageEventAppender` for streamed replies, and the daemon's JSON and SQL conversation stores take the same preparation options as the chat stores. Stored schemas are unchanged and old rows still read. Markdown: chat and UI share one link rule from `@jini-ai/core/text` (UI still accepts `./` and `../`), and saved-memory previews open links in a new tab and keep table cells with backticked pipes whole. PDF and Word text: CMS and the file processor use the same PDF.js options and missing-package check. CMS reads Word files in the same worker, with the same size, time and memory limits, as the file processor. An app that bundles CMS must ship the `mammoth-text-worker.js` file beside the adapter. Spreadsheets: saving and exporting an XLSX file run the same checks as opening it. Validation rules over very large ranges are kept as ranges instead of being expanded cell by cell. Images: slide pictures, generated images and theme pictures take their type from the shared signature check, so GIF, WebP and AVIF are no longer labelled JPEG or PNG. Widgets: admin and CMS share the media editor rules from `@jini-ai/core/media-content-rules`. Agent harness: effort checks, model details and OpenCode setup share one cached model catalog. A run still continues when the catalog cannot be loaded.

## 0.7.70

- Continue and Retry keep working after a rerender of the same conversation. A failed Connect clears once a key is saved another way, and a key the provider refuses with 401 is said in plain words: the probe routes now answer `providerStatus`. A host with no API chat mode can set `byokRuntime.keySaved` so the API row reads "Key saved". The gap trailer may carry a note: `JINI GAP: <text>`.

- Load the chat storage runtime with Kysely alone when the host supplies its kernel. The SQLite compatibility entry still names the database peer to install when it is missing.

- Use a type-only import for ChatMessage in the quick start so Node can run it with type stripping.

- Add a display-only note tool, structured host port and replayable chat part.

- Let hosts compare sanitized reply retries with saved input before launching or attaching to a reused run.

- Keep a revised queued draft when an earlier send completes.

- Keep the database dependency for existing SQLite callers and load it only when constructing a kernel. Identify missing SQL peers when loading a store.

- Keep the transcript following the latest message without a resize notification error when composer height changes.

- Keep interrupted and waiting reply statuses when a run succeeds, while recognizing completed tool calls.

- Escape closes the working directory dialog from either control and returns focus to the folder button.

- The composer's model button no longer cuts the model name at 16 characters. It uses the room the bar has (up to the width of the model list) and is shortened only when it does not fit. A routing prefix written inside a display name is left out of the button, so the model itself comes first. The tooltip and accessible label keep the full name. `shortModelLabel` now returns the whole short name.

- Let hosts select the first sentence or the text after a colon when deriving a conversation title.

- Support versioned interactive screens in assistant replies through an optional host renderer.

- Show Done when a successful reply still has a stale question card.

- Keep masked tool diagnostics and matching HTTP references, mark rejected calls as failed and signal store close failures. Bound interrupted reply recovery, show draft slugs as text and guard term and newsletter edits against stale versions.

- Fold late delegated wrappers onto matching bridge receipts while preserving repeated calls.

- Expose failed message saves and their reasons by message ID in the active chat until persistence succeeds.

- Keep a newer queued draft when another tab sends or cancels its older copy.

- Keep existing host implementations compatible while exposing save failures, IPC peers and calendar availability on the supplied implementations.

- Keep reported currency and token totals through chat replay, reconcile session snapshots by unit, and count repeated result IDs once.

- Settle a Stop received during recovery launch in the same pass and retain the partial answer.

- Let hosts persist active and finished turn admissions across restarts.

- Add Responses provider tool turns and allow hosts to include a supported retired agent ID in their inventory. Export attachCliSession for replay and cleanup of terminal streams.

- Expose retry and last good data for resource status and chat permissions.

- Let hosts bind existing Markdown links to click actions for files recorded on that reply's run.

- Allow HTTPS and host media in reply screens and explain unavailable images.

- Ship the reply screen styles as `@jini-ai/chat/react/styles/screens.css`. Hosts that draw Open UI screens must import it once.

- The chat composer shows at most 10 characters of the model name, in API mode too. It drops the provider in front ("openai / gpt-5.2" becomes "GPT 5.2"); the full name stays in the tooltip and the model list.

- Keep accepted-run notifications separate from dispatch and preserve optional sidebar settings in the preview shell.

- Separate duplicate usage checks from session cost accounting, keep dispatch eligibility explicit and treat HTML list tags as read-only.

## 0.7.68

- `mergeRunEvents` keeps equal `ext` events in one reply. A host that streams content as `ext` events no longer loses a repeated short piece live. Equal ones are matched by occurrence, so a full replay adds nothing and a longer replay of a saved prefix adds only the new ones. Mid-run and peer messages match by their own id, and the run stream's state events match by content, as before. A replay of only the tail needs an `eventId` or a `cursor` on each event.

- The microphone's recording dot shows whole. The composer no longer clips the mic button the way it clips a long label in the same footer slot, and the dot has a ring in the recording colour so it stays visible on light and dark surfaces.

## 0.7.66

- A browser's own `fetch` now works everywhere a port holds it. It was called as a method of the object that stored it, which browsers reject with `Illegal invocation`: a tab stream opened with headers never attached, and a host passing `window.fetch` to the chat transport, the BYOK turn, the A2UI action poster, the attachment validator or the embed widget's stream transport saw every request fail. `@jini-ai/core/contracts/runtime/testing` adds `browserLikeFetch`, a test `fetch` with that rule.

- A host `refreshSignal.subscribe` now refreshes the whole saved history for every agent, including during a local turn. An older snapshot never overwrites or drops the person's unsent, in-progress or just-sent turns.

- On Postgres and PGlite, `messagesVersion` can read one counter instead of every message. Run `CHAT_MESSAGES_VERSION_STATEMENTS` (exported from `store/postgres` and `store/pglite`) in one of your migrations: it adds `ai_chats.messages_version` and a trigger that bumps it on every message write, and is safe for existing chats and to repeat. Unmigrated databases keep working as before.

- Accepting a reused reply ID with a different request now throws `RunInputConflictError` (`code: 'run_input_conflict'`, `runId` of the run that keeps the ID) instead of returning the old run. An identical retry still returns the same run. "Different" means another agent, user message, attachments, folders or queued inputs (the prompt, for clients that send no user message). Hosts: catch it around `createRunAcceptance(...).accept` / `store.accept` and answer with a conflict (for example HTTP 409) so the client can send again under a new ID. `createDurableRunImport(...).importRun(...)` brings a host's finished runs into the store without launching them.

- The AG-UI client keeps the server's `errorId` on the errors it raises, quotes it in the shown message and records the failure under it.

- `ChatSettingsDialog` takes `keepSubagentsRow` to show a host's `subagents` permission row as written. A passed `multipleAgents` port now wins over that row instead of being ignored.

- The chat's runtime menu no longer shows a dead "Use API · BYOK — not configured" row. `ChatPane` takes an optional `onConfigureApi`; while API mode is unavailable the row reads "Set up", is clickable, closes the menu and calls it, and leaves the execution mode alone. Without the prop the row stays disabled as before, and once API mode is available it switches modes as before. `KitChatPaneProps` gains the prop. The admin assistant dock passes it and opens Settings > AI agent with `view=api-key` next to `tab=execution`. `ExecutionTab` takes an optional `apiKeyFirst` and, when it is set, shows the API key side with the key form even while the saved mode is Local CLI; arriving saves nothing. A click on either side of the switch, the highlighted "API key" side included, saves that mode as before and ends the view; an optional `onModeSwitchClick` tells the host about that click, and only that click. The settings screen drops the `view` value from the address (replace, not push) once the AI agent panel shows, so Back and a reload open the tab the normal way, and an unknown value is ignored. A key saved while the saved mode is Local CLI (only possible from that view, and not after a click on the switch) also makes API the mode; a failed save changes nothing.

## 0.7.65

- A host that can announce conversation changes (`refreshSignal.subscribe`, or `subscribeMessages` on the admin chats port) now replaces the five-second idle reload of the open chat.

- Payment card numbers are now masked in recorded tool results, run failures, native tool events and saved tool history, while email addresses, phone numbers and ids stay readable. A card is also masked when its expiry date or security code follows it, and very long JSON results no longer overflow the card scan. New: `redactStandaloneCardNumbers` for this stricter card check (`redactCardNumbers` behaves as before), the `redactCards` redaction option, and `createHelperProcessSupervisor` to restart a helper process with backoff and a retry limit.

- The shared tab stream now sends the headers a frontend session bridge asks for, so page tools reconnect after a reload. Pass the bridge's `openStream` arguments to `openTabEventSource` unchanged.

- - `createForwardingIncidentReporter` now forwards `describe` as well as `record`. A record-only
    reporter can still be bound; `describe` then throws.
  - The line `createJsonConsoleLogger` writes for a failed diagnostics sink now has `errorCode`, so it
    reads back as a structured log record.
  - `planMessageFork` takes an opt-in `boundedScan`: it stops at the selected message and never reads a
    later one. `projectAcceptedInputMessages` takes `throughId` for the same early stop, and no longer
    reads the text of a user row that has no events.

- `@jini-ai/core/primitives` exports `exponentialBackoffMs`, used by the retry delays in these packages. Delays are unchanged.

- `@jini-ai/core/primitives` exports `sha256Hex`, and chat and search use it instead of their own copies. Digests are unchanged.

- The chat pane no longer asks the host for status every five seconds. It checks once a minute (every five seconds while the daemon is offline), re-reads the agent list on open and on focus, and every five minutes as a fallback.

- A tool call with no result is no longer reported as done after a successful run. `deriveToolStatus` returns `unknown` for it, matching the card's "Outcome unknown" badge; after a run that did not succeed it still reads as interrupted.

- Projecting or forking a sparse transcript skips its holes again instead of failing.

## 0.7.64

- Decode CommonMark destination escapes before validating chat links. Derive conversation titles from the first sentence while preserving internal punctuation and dotted names.

## 0.7.63

- Cancelling a page action that never finishes now frees the page queue, so later page actions such as navigation run instead of timing out.

- Tab out of the model or effort menu now continues from its trigger. The Media page tabs move with the arrow, Home and End keys.

## 0.7.62

- The activity line's clock no longer restarts at zero when a turn learns its run id, or when its stream pauses and resumes.

- Approval cards label arguments with the schema title or a readable name, never the raw argument name. Core adds `approvalArgumentLabel`.

- Chat settings hides the Approval cards tab when the host connects no store for it, instead of showing disabled switches. Pass `approvalCards` to show the tab.

- Chat text redaction masks long letters-only and hyphenated values again after `password:`, and after `session:`, `token:`, `key:` and `secret:` when they stand alone. Short ordinary words stay readable. Log, error and export redaction are unchanged.

- Server log buffers take `redact`, `decode` and `maxMessageLength` and can be subscribed to; log files take `redact`; `readLogFileEntries` and `readStructuredLogRecord` are added. New: `createJsonConsoleLogger`, `createLocalIncidentReporter`, `createForwardingIncidentReporter`, `asyncRoute`, `addNullable`, `allowedOriginsFor`, `toAgentPluginToolId`, `confirmationChoiceInterrupt`, `createConfirmationDelivery`, `parseWhyCommentsDiff` and the lost-comment helpers. `extractPostPlainText` takes `maxChars` and `spacing`; `planMessageFork` takes `limits` and `buildForkSeed` a `sourceHref`. Defaults are unchanged.

- The server run finalizer takes new host options: `resumeFromCursor`, `writeAttempts`, `reporter`, `keepLaunchedForLiveSuccessor` and `runTiming`. Each defaults to the earlier behavior. `RunLogPort.warn` can also report `write-retry`.

## 0.7.59

- Translate the "Continuing…" line under a reply whose interrupted run is resuming.

## 0.7.58

- Supply the whole Agent permissions (Full CLI access) connection. `@jini-ai/agent-runtime/agent-permissions` holds the switches, their all-on default and the run options they mean, and `useAgentPermissions` in `@jini-ai/chat/react` connects a host's `load`/`save` store to the chat settings dialog. `createAgentPermissionApprovals` in `@jini-ai/mcp/federation/approvals` turns on both approval cards over a host's confirmation-card port: personal tools that spend, post, send or delete, and native deletes. A run can now carry its own approval cards (`approvals` on `AgentExecutor.run`), or say it is `'unattended'`: it then takes no live session for a card and does not get the person's own tools. The eight switch names are exported as `AGENT_PERMISSION_LABELS`.

- `useAgentPermissions` no longer loads or subscribes to its store while permissions are reported unavailable.

- A failed run with a recorded failure now sends that failure's code, HTTP status and error text over AG-UI. Process output and other run internals are left out unless the host passes `includeInternalFailureOutput: true` to `drainRunFramesToAgUi` (default off). An unclassified failure sends the host's generic sentence.

- Make the Agent behavior switches addressable to the assistant when a dialog has an agent handle, and clarify the stop-on-close label.

- BYOK turns now include a short, redacted record of earlier tool calls, as Local CLI turns already do.

- Hosts can attach an audit sink to an accepted approval-card claim. The receipt carries the actor, the decision, and when it was accepted. Custom text is represented by its choice type.

- Hide the Continue action on canceled turns that carry a tool-step limit notice.

- Clear chat reconnect state when the durable subscription reopens and clear stale transport errors when the saved run confirms recovery. Ending observation during recovery also stops the reconnect. Recovery preserves notices from earlier observers.

- Inline approval cards can mark a choice or batch item with danger to distinguish its approve action.

- A collapsed turn with a failed step colours only the failure count, and a failed tool call's output is marked with an error border and caption.

- The model picker sends one change for a new selection and skips repeated picks of the same pending or saved value.

- Use a plain reason for interrupted chat attempts when saved diagnostics contain only CLI startup output or raw event data. When a saved failure frame carries an error message, show that message without the surrounding event JSON.

- An opened tool group shows its first 10 rows and a "Show N more" button for the rest.

- A sent message and a finished reply's footer show their time on hover.

- On a narrow screen the composer input starts at one line and grows with the text, leaving more room for the transcript.

- Show the message and any carried error reference for a tool request refusal. The HTTP status and protocol code remain available in copied details.

- Show a warning on a user message or assistant reply when saving fails. The assistant can still answer, and a later successful save clears the warning.

- Allow `sendAsNewMessage(text)` to send or queue an ordinary text message while keeping the draft and staged files in the composer.

- A tool gateway call whose `toolId` carries the server prefix no longer shows as a second row. A failed tool row shows the error's message while collapsed, not its raw JSON; the expanded row still has the full output.

- Show one inline approval per card ID in a transcript. Prefer the pending copy and show cards bound to the user message while the assistant row is still absent.

- The composer keeps a saved model that was typed in by hand or saved as an alias: detection now states `supportsCustomModel` for every agent, and a saved alias resolves to its model. Model lists name two models that share a label by their ids as well.

- Close gaps in credential redaction: custom auth headers, quoted Digest parameters and URL userinfo in local diagnostics, more field name aliases, camel-case activation code parameters, keys joined by an underscore, and a slow scan of long dashed text. A mail address answering a field that only mentions a credential is kept.

- When boot closes an interrupted run, the configured reporter records the interruption and the run keeps its reference. The chat shows a plain interruption notice and keeps the reference in the diagnostic details.

- Allow hosts to record a timing summary on completed runs. Assistant replies keep the summary alongside the saved transcript.

- A question card whose call failed no longer reads as answered.

- The floating jump button no longer covers a queued message's actions.

- A run that can not show the native delete approval card is still refused, now with a message that says why (`DELETE_APPROVAL_UNAVAILABLE`). A new agent behavior switch, `allowDeleteWithoutApproval` (off by default), lets the user run it one-shot instead; the chat then shows a `native_delete_approval_unsupported` notice. The assistant can change the switch only through the user's confirmation card. A host that builds `AgentBehaviorSettings` itself must add the new key.

- The "No usable CLI is selected" banner now says what was checked and what to do next.

- A reply's end line, its tool cards and its collapsed tool line now count failed tool calls the same way: a failure that was retried successfully is not counted.

- "Send now" and "Remove" on a queued message are drawn icons in bordered buttons, not text characters.

- Run recovery no longer leaves a launched attempt running for a row that ended during the launch, and waits out the launch grace period before ending a run for its recovery budget.

- When the daemon refuses a page answer with HTTP 403, the browser bridge now closes that attachment and opens a fresh one, so the waiting tool call ends at once instead of running to its deadline.

- Keep explicit provider token totals in saved replies and model traces. An ambiguous zero from a runtime that uses it for missing prices remains unknown.

- The runtime picker popover now takes a host theme: its default light and dark variables carry no selector weight, so a single host class replaces them.

- A stopped or failed reply says when changes were already saved, and a stop no longer reads as a CLI failure.

- Conversation titles keep hex colour codes.

## 0.7.56

- Keep ordinary text such as “Training session: 5 sets” and “session: morning” readable in chat history and page messages. A bare session label triggers masking for token-shaped values of at least 16 characters that contain both letters and digits. Explicit credential labels, quoted session keys, and cookie headers retain their existing masking.

## 0.7.55

- Allow hosts to pass text to the chat pane’s send-as-new-message action. The text sends as a new turn or queues behind the active reply and leaves the composer draft and staged files in place.

- Report embedded send callback failures through the shared logger. Chat redaction also masks explicitly labeled session values.

## 0.7.54

- Restore the dock header selector and add a stable marker for built-in chat headers.

- Give tool search more weight to authored intent and exact vocabulary fragments, keep relevant plugin guides from dropping behind three competing tools, and restore audit search terms.

## 0.7.53

- Secret masking now hides a whole quoted value when brackets stand between the label and the quote, including every string of a list, also in indented code. Strict observability masking also hides signed-URL signature parameters and long hexadecimal `key=` values; text a person typed in chat keeps those. Observability also masks such a value after a colon: header names, JSON keys and cookie headers, including `set-cookie` as a list or a single string. A validation message listed under a secret label, such as `{"password":["This field is required."]}`, is now masked too. Nested objects stay readable. An entry of `pageSecretRedactionRules` may carry a `within` pattern; `redactPageSecretText` honours it, so pass the rules to it whole. `@jini-ai/core/redaction` additionally exports `VALUE_OPENERS` and `SIGNED_QUERY_RE`.

## 0.7.52

- Send no longer waits for the model catalog when a model was already saved or picked: the chat pane sends that model and effort as they are, and writes nothing back until the list settles. If the list does not load, the pane says so and offers Retry while Send keeps working. Without a saved or picked model, Send waits as before.

## 0.7.51

- When an agent cannot connect to an HTTP or SSE tool server, the reply now says which servers were left out. The chat also shows the existing notice for a tool server that did not load.

- Honor advertised MCP transports and continue with the session model when a legacy model selection is refused.

- Export `historyForTranscript` from `@jini-ai/chat/core`: the history a transcript may be built from, without unanswered assistant turns.

- A link to another website in the assistant dock's header opens in a new tab again. The chat pane's link guard now also covers content that is inside the pane on the page but rendered from outside it.

- Keep the selected chat visible when its transcript fails to load, and restore its history after a successful retry. Sending stays blocked until the transcript loads.

- Restore the latest conversation draft, folders, and staged files when a pane remounts after its opening draft has transferred.

- Show the long-chat notice using measured context occupancy when the runtime reports it. Keep the measurement separate from billed input tokens.

- Remember the highest dismissed long-chat notice for each conversation during the browser session. Switching away and back shows it again only after the conversation reaches the next level.

- Only use an input count for the long-chat notice when it measures a single call. Older saved counts with unspecified scope no longer trigger false notices.

- The long-chat notice's "Continue in new chat" and "Dismiss" are now icon buttons with tooltips, so they no longer wrap in a narrow chat dock.

- The long-chat notice and the context warning no longer read a reply's summed input count as the size of the chat. They use the last model call's size where the agent reports it (Claude, live Codex) and stay quiet where it does not. Token totals and costs are unchanged.

- Keep the opening composer’s text, folders and staged uploads while a saved conversation loads or while switching away. A load failure shows its reason and a retry action, and sending waits for the transcript to load.

- Restore pending opening drafts after a reload when a pane has a remembered conversation and its own storage scope. Text, folders, and validated staged files use the existing conversation draft cache limits.

- Clicking outside the open assistant picker no longer pulls focus back to the picker button, so the message box you clicked keeps it and takes what you type. Escape still returns focus to the button.

- A template such as `password={pwd}` that a person types in chat is no longer masked. Only a bare name in braces with no digits, quoted or not, is left as written. `redactSecretShapes` takes `keepPlaceholders` for this and is strict without it, so logs, saved errors and exports mask it.

- A quoted assignment such as `password="…"` is now masked in saved chat text, logs and exports. The quotes stay and the value is hidden, with double, single or JSON-escaped quotes. A value cut off before its closing quote is masked to the end of its line. Before, only an unquoted value was masked.

- Keep the composer, focus and attachments in place as the remembered chat loads.

## 0.7.50

- Background run notifications: a run that finished before the page loaded is no longer reported, one that finished while its chat was hidden is reported even if the person returns before the next status check, and known runs survive the host removing and restoring the `backgroundRuns` option.

- Translate per-action approval labels and the decision delivery failure message.

- Let hosts receive a completion signal for a known run when its conversation is off screen, including after a dropped connection recovers.

- A send that starts after you switched chats can no longer take the other chat's identity. The run keeps the conversation it was composed in, a send whose run context names a different conversation is refused before anything is dispatched, and `ensureConversationId` from a superseded pane resolves `null`.

- Expose whether the leading slash command was typed and whether all text was the person's own through the composer, queued sends, and retries.

- A stored queue no longer offers messages for a second send after they went out as one joined message and the storage cleanup failed. Recovery now reads the accepted input receipts in the transcript.

- Let hosts offer a per-chat memory switch with its pending and failed save states.

- A message submitted while a host's `conversation.cancelAndWait()` is still waiting for the server is now sent once the reply stops, instead of waiting behind "Continue queue". Messages queued before the stop stay held, and hold everything queued after them.

- Export `joinInputProvenance`, `acceptedInputsFromMessages` and `ChatInputProvenance` from `@jini-ai/chat/react`, so a host that rebuilds the chat pane can keep accepted inputs and their origin.

- A message queued behind a running reply is no longer lost when you switch chats and come back, even without a queue storage port. A message whose attachment was still uploading comes back held until the file is added again. Hosts that remount `ChatPane` per chat pass `queueMemory` (created with `createChatQueueMemory`; `useAssistantChats` and `useStoredConversations` return one).

- A queued message or draft restored from storage, and a retried message, no longer claims that its command was typed or that all its text is the person's own. Only live input sets `leadingCommandTyped` and `allTextOwn`.

- Show when a reply reached its length limit, including saved replies with older provider stop reasons.

- Keep following a streaming reply when browser scroll anchoring adjusts the position after a row shrinks.

- Ignore transcript callbacks from a pane that has been replaced during a chat switch.

- A tool call the person declined now shows as cancelled instead of done, and an older batch item that recorded a refusal as successful is no longer counted as completed.

- The buttons on a failed turn (Retry turn, Continue queue, Copy details, Switch agent) have their own `jini-` classes and a quiet, icon-height style, so they no longer take the host's filled button look.

- A small scroll up near the bottom of the transcript now stops it from following the newest output. Following resumes once you scroll back to the bottom.

## 0.7.49

- The approved, denied and answered lines of an approval card are now translated in every chat language.

- Let hosts redact whole assistant replies and thinking before saving chat history or durable run progress.

- Show each approval card of a batched call with its own outcome, also after the chat is reloaded. A card from an older chat that cannot be matched to an item reads "Cancelled" only when that is certain, and "Done" otherwise.

- A confirmation card the person cancelled now closes as "Cancelled" instead of "Answered", also when the tool then ends as a failed call or the card belongs to the agent CLI's own tool call. A single approval card whose offered choice is `allow` or `deny` now reports "Approved" or "Denied".

- Keep artifact markup hidden when a reply contains multiple artifacts and a card splits one of them.

- Export `withErrorReference` from `@jini-ai/chat/react`, so a host's own MCP-UI tool caller can show a server error with its incident id the way `ChatPane` does.

- Keep a streamed failure visible when the provider sends a terminal notice afterwards.

- Offer Copy details for every failed tool card. The copied diagnostic includes the reported error ID when available.

- The embed widget's SSE transport now reports an `end` event with reason `error` as a failed run instead of a completed one.

- A refusal sent as a flat `{ code, message }` body now shows the server's message, and its error id is printed with it in the embedded chat and in confirmation dialogs. `@jini-ai/admin` depends on `@jini-ai/protocol` to read these bodies.

- Keep interactive cards in transcript order when an assistant reply also contains an artifact.

- Explain unexpected run exits in plain language, including whether the run can be continued. Copy details keeps the process exit code and signal available.

- Report a truncated response with the exact terminal reason `output_limit`, show a notice in chat, and stop before executing any tools from the cut-off response. Consumers with an exhaustive list of reasons must handle `output_limit` as a finished turn with potentially partial content.

- Read legacy and nested API refusals consistently and preserve incident references from either format.

- With reply redaction configured, a cut-off final reply no longer replaces the longer saved one just because its unredacted text is longer. Both are now compared as they would be stored.

- Keep newly staged attachments visible in the composer tray while preserving keyboard focus.

- Use theme tokens for settings font weights and the select chevron colour. A host changes the chevron colour with `--jini-ui-control-chevron-color`.

- A message whose reply was stopped is no longer resent to the agent as never delivered. The next prompt carries it, with the partial reply, as context that must not be answered or continued unless the newest message asks. `historyForTranscript` now keeps a stopped reply as a labeled note instead of dropping it.

## 0.7.48

- Keep admin chat bindings compatible with the exported chat components and save outcomes, including older hosts whose save callback returns no result.

- Approval cards in `ChatPane` are styled without `reference.css`, from the pane's own colours in light and dark, at zero specificity so host rules win. `reference.css` no longer falls back to fixed white, black and yellow; it reads the shared theme tokens.

- An approval answer that may have been delivered is no longer reported as expired or offered for retry. A resume endpoint sends `APPROVAL_DELIVERY_UNKNOWN_CODE` (exported from `@jini-ai/chat/server/ag-ui/resume`), either in a failed response body or as a `RUN_ERROR` code; the approval relay then answers with the new optional `maybeDelivered` copy and `structuredContent.mayHaveBeenDelivered`.

- - `runOperation` takes the caller's `signal`. When it has aborted and the work throws that abort, the
    operation ends `cancelled` and nothing is reported. Any other failure is still reported.
  - Page executors in `createFrontendSessionBridge` get `{ signal }` as a third argument, so they can stop
    when the call is cancelled.
  - `sniffBinaryMedia` names HEIC, TIFF and Photoshop files, recognizes fragmented MP4, and reports Apple
    M4V as video instead of audio. Check your own list of accepted types: these files used to give
    `undefined`.

- Make copy and fork icons easier to see and remove the line and extra space below replies.

- Use contrasting theme colors for sent messages in light and dark mode.

- Added `ChatDockHeader`, a stateless title bar for a docked chat with New thread, Expand and Close buttons.

- Keep the Interrupted label and accessible token count when a reply has no displayed duration or cost.

- Chat settings can show "Use multiple agents", with an info tip, under "Agent behavior": pass `ChatSettingsDialog` the optional `multipleAgents` port (`ChatMultipleAgentsPort`). The host saves the value and applies it to a run with `resolveMultipleAgents({ on, supportsSubagents })`, which returns the run's `nativeCapabilities.subagents` value and the guidance text to add.

- Connect `ChatPane` to a daemon in one call.

  - `@jini-ai/chat/react`: `createDaemonChatPaneProps` (and `createDaemonRuntimeAccess`) supply `runtimeAccess` and `uploadAttachments`, with `overrides` and `omit`. A failed agent listing keeps the server's text, code and request ID, and a 401 or 403 does not read as offline.
  - With the new `isDevMode` prop, `ChatPane` warns once per mount about control props that are missing. Pass your bundler's dev flag, for example `import.meta.env.DEV`. List the ones left out on purpose in the new `omittedControls` prop.
  - `@jini-ai/daemon/http`: `chatPaneRoutes` returns the agent, liveness and attachment routes, each behind the required `requireAuth` hook, with the upload owner from `ownerIdFor`. Attachment lookup is not included.

- A composer plus-menu item can carry a `submenu` (rows with an icon and an optional on/off switch), shown inside the "+" menu with arrow-key support. `@jini-ai/connectors/react` adds `useConnectorsMenuItem` and `connectorsMenuItem` for a Connectors submenu. Items without `submenu` behave as before, except that when any item has a submenu, attach-files moves into the "+" menu. A connection that needs sign-in shows that in its row and opens Manage instead of showing a switch. The Connectors submenu also takes `errorText` and `scopeId`.

- The SQL chat stores have `recentMessages`, an owner-scoped read of the newest messages across conversations. It is optional on the `ChatStore` port.

- The runtime picker can list a retired runtime: set `retiredReason` on a `ChatPaneAgent` to show it with that reason, not selectable. Without it, retired runtimes stay hidden.

- The fetch SSE transport accepts an optional `onSettled` callback that reports each run's outcome once: completed, failed, canceled, or incomplete when the stream closes without an end frame.

- The Send button fill and ink can be themed with `--jini-chat-send-fill` and `--jini-chat-send-ink`. Unset, both look as before.

- The chat settings dialog can draw a display item as a button (`role: 'menuitem'`), and publishes agent handles for items and tabs when the host supplies them.

- Give the chat title a larger rename target and use the available header space. Widen the chat list, move deletion into each row’s actions menu with a larger touch target, and mark scrollable model choices with edge shadows. The fallback list now reads “Suggested models”.

- `mapJsonChatSseFrame` can map `tool_use` and `tool_result` frames to the chat's tool events when the host passes `toolEvents: true`.

- A tool call with an unconfirmed outcome now has a muted mark instead of a red failure mark, and a failed run is no longer headlined with the CLI startup line "Reading prompt from stdin...".

- Choose contrasting text for custom user bubble backgrounds when the host leaves the ink color unset and the browser supports automatic contrast colors.

- Codex token usage now describes the reply it is attached to. A live chat reply counts all of its model calls, not only the last one, and also reports `lastCallInputTokens`, which the context-size notices use. A resumed one-shot Codex run can only report totals that include earlier replies; its `usage` event is marked `includesEarlierTurns`, the reply shows the figure labelled as such, and it is not added to other replies' counts.

- Move keyboard focus into the add menu, keep navigation in the active menu, and restore focus on Escape.

- Keep waiting messages visible after a failed or canceled reply. Retry the interrupted turn or send the waiting batch with Continue queue.

- Continue the chat queue without replaying the interrupted request in the Local CLI prompt.

- Leave arrow keys to controls in the pinned conversation panel row and respect keyboard events that were already handled.

- Keep the conversation menu open through the delete click in browsers that do not focus buttons on mouse down.

- Remove a saved queue row that already appears with the same message ID and text in the transcript.

- Make queue recovery unavailable while the chat pane is disabled.

- Hosts can add buttons beside the assistant title and pin a row above the Chats list. The title keeps its own accessible heading.

- The reasoning-effort menu accepts a host footer: `ChatPane` takes `runtimeEffortMenuFooter`, and `AgentRuntimePicker` takes `effortMenuFooter`.

- A request refused with a 403 is no longer reported as "Not logged in" and canceled because the same output mentions authentication. The reply is marked failed and shows the CLI's own line. An explicit sign-in message still counts as signed out.

- Themes can give the admin shell a frame: a picture behind the page, frosted panels, a pill navigation and a separate top bar. A theme's `manifest.json` may list `backdrop` pictures (light and dark) and a `layout`; theme CSS has new optional frame tokens; `themeLook` and `applyThemeLook` mark the root element, and `@jini-ai/theming/shell.css` draws the frame. `@jini-ai/theming/glass` is an opt-in Glass theme: `createGlassTheme` takes the host's own pictures, and without them the page is a soft gradient. `service.backdrop` answers for built-in themes too. A theme layered on a built-in keeps its pictures and layout unless it brings its own, and removing the active theme returns to that built-in instead of the default. Themes that use none of this look as before. The toggle thumb, search field, interactive-surface background, composer fade, popover, code toolbar and embedded widget code block now read tokens that default to their previous colours.

- Apply the current chat text guard to restored messages before building their receipts and run context.

- Keep queued inputs waiting until a retried turn completes successfully.

- Let the open conversation switcher move focus from its trigger into the rows with Arrow Down.

- Localize queue recovery actions, publishing history labels, and run completion notifications.

- Merge saved queue edits by input identity so panes sharing a conversation preserve each other’s edits.

- Include the conversation title in the accessible name of its actions menu.

- Use a themed loading ring while the runtime picker waits for its first results.

- Omit zero-second durations and duplicate running totals from completed replies.

- The "Using:" plugin bar is styled from the chat pane stylesheet with theme tokens (quiet border, solid background, light and dark), and no longer overlaps messages. Hosts can target `.jini-chat-plugin-usage` and `.jini-chat-plugin-usage__chip`.

- Keep saved queue data intact during read failures and restore it when storage becomes readable.

- Export `availableMessageId` and `preparedQueueText` so a host's own conversation controller can treat restored queue sends the way the chat pane does.

- Keep transcript rows intact when saved queue IDs collide and a send is refused.

- Retain a continued queue and its attachments if dispatch fails, and show a recovery error.

- A tool call refused for its arguments now shows the first line of the original error, redacted, below the plain-words sentence, so the reader can see which argument was wrong.

- A rendered visual is reported as drawn only when the renderer says so. Silence is no longer success.

  - The one-shot render tool now returns `renderStatus`: `drawn` or `table` (both `rendered: true`), `failed` (`rendered: false`), or `unconfirmed` as `{ delivered: true, renderStatus: 'unconfirmed' }` with no `rendered` field. The `confirmation` field is gone.
  - A surface asks for a receipt with `surfaceProperties.renderReceipt`; `A2uiSurfaceCard` answers with the reserved action `jini.surfaceMounted`. Surface content may not use that name.

  What hosts must change:

  - Branch on `renderStatus` instead of `!rendered`, which is also true for `unconfirmed`.
  - Bind `ChartDrawReportContext.Provider` (`@jini-ai/ui/charts/react`) as `surfaces.interactiveUi.DrawReportProvider` for `@jini-ai/chat`. Without it, a surface with registry components such as charts stays `unconfirmed`, because the card cannot tell a drawn chart from its data table.
  - Deliver the `jini.surfaceMounted` action to the actions route. Never turn it into a chat message.
  - A custom surface renderer stays `unconfirmed` until it sends the receipt (`buildRenderReceiptMessage`).

- Hosts can opt into per-conversation queue storage. Restored messages wait for an explicit send or removal and name files that need to be added again.

- Keep an interrupted reply if its replacement cannot start, and show the retry refusal separately.

- Keep a saved queue batch recoverable until the transport accepts it, then retire only the accepted inputs.

- Retry a refused queued batch from the send error instead of sending the unfinished composer draft.

- Allow Retry turn to restart the failed reply when its queued batch is paused, keeping the queued messages for later.

- Reload the saved queue when the storage owner changes for the same conversation.

- - `ChatPane` and `Composer` take `workingDirectoryIcon`, a Remix Icon name for the composer's
    working-directory button. The default is still `folder-line`.
  - `createMcpOnlyToolPolicy` takes `subagents: true`, which allows delegation and keeps every other native
    tool denied. The default is still off.
  - The external driver reads `toolId`, `tool_id` and `name` as the id for `describe_tool`, and
    `max_results` as the limit for `search_tools`, like the MCP tool server.

- `sqliteKernel`, `openSqliteFileKernel`, `openMemorySqliteKernel` and the chat history store accept optional `observability` and `tables`: each statement, `BEGIN` and `COMMIT` is timed and labelled with its operation and table, never SQL text or values. A later call can turn timing on for a kernel that already exists; a second, different port for the same connection throws. Without the option nothing is wrapped.

- Keep the browser queue active across renders that recreate its storage adapter with the same prefix.

- Keep the chat surface working when a host throws while sending a render receipt.

- TodoCard: optional `defaultExpanded` and `announceOnMount` props, a polite live region for the current step and completion, and an optional stylesheet at `@jini-ai/chat/react/styles/todo-card.css`. The count now includes finished items only. A to-do card pinned above the message box is no longer cut off at 64 px.

- `ChatPane`, `MessageList` and `MessageRow` take an optional `onRetryToolCall`; with it, a failed tool card shows a Retry button once the run has stopped. Without it nothing changes.

- Hide Retry for a tool call whose outcome is unknown.

## 0.7.47

- Outline the conversation list's tick boxes clearly in light mode too.

- Show the conversation list's delete button on touch screens, and use readable ink for its heading, search hint and active row.

- Chat settings has a new "Agent behavior" tab. "Always on" moved there from "Agent permissions" and "Compact chat history" moved there from "Display"; both keep their ports and saved values. The tab shows only when the dialog has a row for it.

- Lay out approval cards and question forms in the reference stylesheet: dark cards in dark mode, spaced labels and aligned buttons.

- `ChatPane` takes an optional `attachmentDescription` that says what can be attached. It is the attach button's tooltip and accessible description, and shows under "Attach files" in the add menu. Without it nothing changes.

- The end line of a successful run now says "Finished with N tool errors" instead of "Done" when tool calls in it failed.

- A tool call that failed because the page was not connected now shows one plain sentence in the chat instead of the model-facing `frontend_disconnected (retryable)` text. The model and the copied diagnostic keep the original.

- Hosts can now tell a message the person typed from one sent by code. `runContext` receives `origin`: `'composer'` only when the person typed and sent the words, `'programmatic'` for anything code wrote or sent, including a draft code filled and the person then edited. Treat an absent value as `'programmatic'`. `useComposerVoiceInput` now inserts transcripts with `composerHandle.insertDictation` when the composer has it, so microphone dictation counts as `'composer'`. `insertText` stays `'programmatic'`. A host that rewrites the person's own draft, for example to redact it before sending, can call `composer.setDraft(text, { keepOrigin: true })` to keep its origin.

- The "No usable CLI is selected." banner now has a button that opens the agent picker when switching to BYOK would not help.

- Give the chat pane's notices and fallback agent icon dark colors, readable light-mode text and placeholders, one composer font, and a New thread button that never wraps.

- `ChatPane` accepts a `reporter`, so a failed queued message or agent-control action shows an error id and is recorded.

- `ChatPane`'s `composerHandle` has `stopRun()`, which stops the current run the same way the Stop button does and does nothing when no run is active.

- Walk the conversation list with the arrow keys, and return focus to the button when the list or the working directory popover closes.

- The model menu in the composer bar can show a host control under its choices, through `runtimeModelMenuFooter` on `ChatPane` or `modelMenuFooter` on `AgentRuntimePicker`.

- A failed chat save is now visible to the host. `persistUserTurn` resolves with `saved` or the failure's reason and code (it still never rejects), `useAssistantChats` takes `onMessageSave` to hear every save including later retries, and `ChatPane` and `MessageList` take `messageNotices` to show a short notice under a user message.

- Separate the Always on setting from the permissions card above it.

- A `ChatPermissionsPort` capability row can name the chat settings tab it shows in with `tab` (`'display'`, `'permissions'` or `'behavior'`, typed `ChatSettingsTab`). Without it the row stays under "Agent permissions".

- `chat.get_state` now returns a `revision`, and accepts `sinceRevision` with `waitMs` to return when the pane state changes instead of being polled. Calls without them behave as before.

- `ChatSettingsDialog` takes an optional `stopOnExit` port (`ChatStopOnExitPort`) and shows "Stop AI chat when you exit chat assistant" under "Agent behavior", off unless the port says `on: true`. The host saves the value and calls `composerHandle.current.stopRun()` when its chat assistant closes.

- The to-do card header fills the card without overflowing, and its count is readable on a dark theme.

- Reply text no longer touches the tool cards above or below it.

- New opt-in stylesheet `@jini-ai/chat/react/styles/conversation-list.css` styles the conversation list and title. The admin `dock.css` no longer repeats those rules: a host that loads it must now also import `@jini-ai/chat/react/styles/conversation-list.css`, before `dock.css`, to keep the same look.

- `isForkSeed` is exported from `@jini-ai/chat/core`, so a server can recognize the seed message of a split chat and keep it in the next prompt.

- A failed turn shows one short message with its error code. Exit codes, run ids and process output moved behind "Copy details".

- `useAssistantChats` takes an optional `pickConversation`, used when no last conversation is remembered (or the remembered one is gone). `pickNewestIdleConversation` is a ready picker. Without it an empty new chat opens, as before.

- Retired runtime ids are listed once, behind `isRetiredAgentId`, which the chat picker and the agent routes share.

- Add `scrubStoredChatSecrets` in `@jini-ai/chat/store/runtime`: removes pasted keys from chats stored earlier (titles, message text and message events). It works page by page with a resume cursor, has a counts-only dry run, keeps order and timestamps, and leaves rows of active runs and rows edited meanwhile. A host calls it; nothing runs it automatically. The pass also covers saved run requests, attempt bases and the SQLite run event log, with `attempts` and `events` counts in the result. A key split across two separately stored chunks is not recognised.

- Recognise "You've hit your limit", "hit your weekly limit" and similar wordings as a spent limit: they are now classified as `RATE_LIMITED`, and durable recovery does not retry them. Rate and request throttles stay retryable.

- A first message such as "Make us an Instagram ad" is titled "Instagram ad", not "Us an Instagram ad".

- A follow-up message to an agent without its own session memory now includes a short, redacted record of earlier tool calls and their outcomes, so completed work is not repeated.

- A host's title for a tool call now names it in the transcript and tool group, not only the progress line. Plugin chips that only have an id show it as words.

- Files dropped inside folders now keep their relative path through upload and claim (`relativePath`), so same-named files stay apart. The upload route refuses absolute paths, `..` segments and control characters.

## 0.7.46

- The attachment preview opens text and tables in a larger dialog, shows its notes above the content, keeps one line per row for plain-text CSV, TSV and log files, and lets a keyboard user scroll the text pane.

- A brief provider outage or rate limit is no longer reported as "Not logged in" because the same output mentions authentication, so the reply is retried. A real sign-in stop now also shows the CLI's own line.

## 0.7.45

- Stop keeps the result of a tool call that had already finished, instead of showing the call as failed.

- A saved reply or composer history that cannot be read or written is now reported once per failure streak. An HTTP error on a saved-reply read counts as a failure instead of "unchanged". Polling and history recall carry on as before.

## 0.7.44

- A provider turn that reported an error stays failed when its end frame says stop.

- A sentence that a tool call interrupts stays whole in the chat: it no longer gets a paragraph break in the middle, in the saved text or on screen, and the tool card follows the finished sentence.

- The chat shows the daemon's slow-run notice as a status that clears when output resumes or the run ends. A host that registers its own `slow_running` renderer keeps it. The notice no longer splits a sentence or resets the activity line.

- Route diagnostics through the shared logger so the log-safety ratchet passes. The `routine-wake-reconcile-failed` log entry now reports the error's class and code instead of its message; the `onError` callback still receives the original error.

- Restore search keywords and example requests dropped from tool metadata.

- The agent picker accepts a partial agent list while detection is running: with `scanning` set it
  shows no "No available code agents" state, and `ChatPane` (and `useChatPane` with the new optional
  `agentsLoading`) keeps a selected agent that has not arrived yet instead of replacing it.

- Allow callers to scope durable run lookup by workspace and conversation alongside principal.

  Close the composer's Add context menu after accepting files or submitting a message.

- Surface permission refusals for gated page requests with the server's permission guidance.

- Apply the dark palette to composer menus, the runtime picker, and chat settings controls.

## 0.7.28

- Fix the composer sticking on "Waiting for the active model catalog." with no way out. While the host is unreachable and no agent catalog has answered, the chat pane now shows a stalled-catalog message with a Retry button, and agent failure cards cover the same case (#142).

## 0.7.27

- Local owner chats now keep eligible Claude sessions between turns by default. AssistantHost supplies conversation identity and releases sessions on deletion or shutdown. Durable launch callbacks receive trusted chat identity. Kernel security mode `host` keeps process reuse enabled and locks the OS-account mailbox unless `security.singlePrincipal` is true. Only agents with a live adapter register for peer mail. Multi-principal services must set `liveChats.multiPrincipal: true` to disable reuse and the local mailbox before the first turn.

## 0.7.26

- Run checkpoints no longer parse the saved `events_json` row: the receipt delta splices only the changed tail and always reports the stored events, and the full path lists saved tool entries in SQL (SQLite `json_each`, PostgreSQL 16+ `json_array_elements`), parsing only tool bodies the new events lack. History compaction is on by default: `createChatMaintenanceForKernel({ kernel }, { historyCompaction })` (default `true`) adds `compactFinishedRuns`, which `startChatExpirySweep` runs once per process and which never touches queued or running rows. `ChatSettingsDialog` takes an optional `historyCompaction` port for a "Compact chat history" switch, and `HISTORY_COMPACTION_INFO` explains the setting: turning it off makes the app's memory and database grow substantially on long, screenshot-heavy chats.
- A tool result's image can now be a reference to a stored file instead of inline base64: `ToolResultMediaBlock` gains `{type:'image', mimeType, url, byteLength?}`. The chat tool card loads it from its `url`, lazily, and only for http(s) or same-site paths. Inline images render as before.

## 0.7.25

- `events_json` writers store a persisted projection of a turn's events instead of every raw line. Split 65,536-character raw chunks are reassembled and dropped when the message already holds their tool call or result (Codex `mcp_tool_call` frames are rebuilt into tool_use/tool_result, images into `media`); other raw lines are cut to 4 KiB. Measured on a 46-message screenshot chat, stored events_json fell from 148.9 MiB to 44.5 MiB.
- Tool inputs over 64 KiB have long strings cut with a marker that keeps the original size. An input still over 64 KiB becomes a stand-in object keyed by `__jini_truncated__`: `{ __jini_truncated__: 1, toolId?, inputSha256, originalChars, originalBytes, keptChars, preview, reason }`. Code that reads stored tool inputs should check for that key. The durable re-execution guard (`isCutToolInput`) fails closed on a cut input: any call of the same tool counts as possibly already run.
- New exports from `@jini-ai/chat/store/runtime`: `compactChatEvents` and `compactAttemptBases` rewrite rows stored before this change. They run in bounded batches, rewrite each row in one transaction under a full-value compare-and-set, skip active runs, and are idempotent.
- `messagesJson` pages message metadata through the `pageMessages` keyset and reads one message's events at a time, so loading history holds the largest row rather than the whole chat. The chat list no longer copies every assistant row to count mid-run messages.

## 0.7.24

- The runtime picker shows a CLI's version as one short token (from `@jini-ai/core`'s `shortAgentVersion`), and the status cell can shrink, so a long version line such as Hermes' no longer runs over the agent name. The cell's title holds the raw line.

## 0.7.20

- Add the "Always on" setting (`ChatAlwaysOnPort`).
- Keep the composer bottom bar on one row at narrow widths, with a round Send and Stop button.
- Drop "Default" and "Max" from the reasoning picker for local CLI agents and preselect the agent's own default level.
- Style chat markdown tables with the shared dashboard table stylesheet.

## 0.7.16

- Shared approval card with target preconditions and retry; approval-card claim consumption extracted.

## 0.7.15

- Adds a Continue button when a turn hits the tool-turn cap (status event `code: "max_tool_turns"`).
- Adds a "Continue in new chat" notice at 200k input tokens and every 50k after, using the host fork handler.

## 0.7.14

- Fork a new chat from any message.

## 0.7.19

- Receive peer messages as quoted text and refresh stale model inventory after daemon restarts.

- Publish an authored example for reading a chat transcript.

- Chat installs `@jini-ai/agent-runtime` for durable-run recovery. The host supplies `@jini-ai/ui` and React for opt-in UI entries. Headless consumers do not install them.

## 0.7.7

### Changes

- Split the assistant MessageRow renderer into smaller tool, text, event-group, and section renderers.

## 0.7.6

### Changes

- Place Copy and the other assistant reply actions directly below the reply, above the usage summary and the Done notice.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, the extraction from the CMS host into Jini and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add reusable assistant sessions, durable run bindings, AG-UI resume support, and host-supplied browser ports.
- Keep the current answer controller when an older answer settles, simplify pin controls, and declare Zod as a required runtime dependency.

## 0.7.2

### Patch Changes

- The "Jump to latest" button is an icon-only round arrow at the message list's bottom-right, just above the composer: a down arrow when scrolled away from the latest message, an up arrow ("Jump to top") at the bottom of an overflowing transcript, and hidden when nothing scrolls.
  - @jini-ai/agentic@0.7.2
  - @jini-ai/core@0.7.2
  - @jini-ai/db@0.7.2
  - @jini-ai/diagnostics@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1
  - @jini-ai/db@0.7.1
  - @jini-ai/agentic@0.7.1
  - @jini-ai/diagnostics@0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [8fe045b]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [39cf677]
- Updated dependencies [2364f89]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [1cf0306]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0
  - @jini-ai/ui@0.7.0
  - @jini-ai/db@0.7.0
  - @jini-ai/agent-runtime@0.7.0
  - @jini-ai/agentic@0.7.0
  - @jini-ai/diagnostics@0.7.0
  - @jini-ai/protocol@0.7.0

## 0.6.23

- Security hardening.

## 0.6.22

- The full CLI access notice shows once per conversation, also after replay or remount.
- A validated extension renderer can declare that it shows a failed turn's explanation (`terminalNotice`); the generic notice stays when the renderer is absent or refuses the payload.

## 0.6.21

- Per-chat memory churn stopped: run checkpoints are size-scaled (`checkpointIntervalMs({ bytes })`: 1 s, 3 s from 1 MB, 10 s from 5 MB) and written as guarded SQL deltas (append or text-tail splice under a length+tail receipt), falling back to a full checkpoint on mismatch. A completed checkpoint is never retried unchanged.
- Leaner reads: message-scoped run heads, lean transcripts for acceptance and recovery, a conditional history read keyed on the connection-wide version, and `hasActiveRuns()` as a single-row probe.
- Mid-run sends are deduplicated by accepted-input id (two sends with equal text are both kept); Cmd/Ctrl+Enter sends instead of cancelling; "Sending…" clears once the send is accepted; the queued label uses the status pill.

## 0.6.19

- A direct MCP call (`mcp__<server>__X`, any CLI) shows as one row even when the MCP server normalized its arguments before the bridge saw them: once the CLI's own result has arrived, the call pairs by name with the bridge's `X` row between the two. Equal-input pairing still runs first across the turn; refusals and open calls never pair by name.
- The chat model picker names raw catalog ids friendly ("Claude Opus 5.5", context and date suffixes kept), shows "Offline fallback" only once the live model list has actually failed rather than while the host is still probing, and closes on Escape from the menu or its trigger even when an ancestor stops the keydown.
- A reply's "Done · time" runs from the person's send to the run's end for every CLI; the CLI's own reported duration, which leaves out its start-up wait, is only the fallback.
- Keep failed tool receipts visible unless a matching canonical call also failed, including buffered CLI receipts.
- Remove an obsolete hook lint directive for an uninstalled rule.
- Document the two 0.6.x fetch fallback exceptions, inject fetch in repo hosts, and redact expiry/React callback exception logs.

## 0.6.17

### Patch Changes

- Carry picked folders as per-message folder references, with draft and sent-message chips, persistence and replay.
- Preserve ordinary typed paths while redacting glued-on secrets and slash-containing keys.
- Handle npm 12 pack JSON through the shared parser in isolated-consumer tests.
- Treat Node builtin dependencies as builtins when copying isolated runtime fixtures.

## 0.6.13

### Patch Changes

- 3feabff: Keep standalone MCP-UI questions answered across history replay through resource-bound accepted-input receipts. Preserve readable question and option labels, accessible frame titles, and waiting activity until an answer is recorded.
- e5f4969: Chat transcript fixes: answered approval/option cards show "<title>: <option label>" instead of raw values; mid-run follow-ups read "Queued — read after the current step" until consumed, render as ordinary transcript rows at the point they were sent; standalone approval forms show "Waiting for your answer above"; text from separate assistant steps is joined with a paragraph break.
- f1b2266: Keep collapsed tool details compact, bound and redact error previews and tooltips, and show complete stored tool text on expansion. Add long-chat DOM and page-reader regression coverage.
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

- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [6ecbdb2]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13

## 0.6.12

### Patch Changes

- chat: typing while a choice card waits queues the message instead of cancelling its tool call; answered choice cards keep their question and report option labels, not values; mid-run follow-ups read "Queued" until consumed; one steady thinking clock.
  - @jini-ai/core@0.6.12

## 0.6.11

### Patch Changes

- Honest turn footers (done / stopped / interrupted), answered question cards keep their question and chosen labels, readable conversation titles and counts; the usage tooltip reads "N output tokens".
- Mid-run message relay for MCP-bridged engines (Codex, ACP, Antigravity): `registerMessageRelayRoutes` on `@jini-ai/daemon/http`; mid-run messages queue instead of interrupting, and recovery waits on an uncertain probe.
- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11

## 0.6.10

### Patch Changes

- f9d9894: Hide recovered tool failures when tool calls are hidden. Keep unrecovered failures in one compact, localized disclosure per reply, preserving their existing details.
- 8ff5653: Make the chat-pane transcript readable from outside the component — a must-have for an AI (or an
  e2e harness) verifying that commands it gave the pane (create a form, add a user, change a
  permission) actually happened.

  Before this, `<ChatPane>` fully encapsulated its conversation state: `useConversation()`'s
  `messages` never left the component, `ChatPaneProps` had no callback that reported the live message
  list, and the rendered transcript (`MessageList`/`MessageRow`/`ToolCard`) carried zero
  `data-agent-element` tags — unlike every other interactive surface in this app's reference pages.

  - `ChatPaneProps.onMessagesChange?: (messages: ChatMessage[]) => void` — fires with the full message
    array on every change, mirroring the existing `onActivityChange` pattern. Each `ChatMessage`
    already carries its `events` array (`tool_use`/`tool_result`), so a subscriber gets complete,
    structured tool-call data for free — no DOM parsing needed.
  - `data-agent-element="chat-transcript"` (role `list`) on the message-list container, and
    `data-agent-element="chat-message-<id>"` (role `region`) on every message row, so `page.*` DOM
    tools can enumerate the transcript the same way they read everything else in this app.
  - `ToolCard` now wraps whatever it renders (any of its dozen built-in card variants, or a host's own
    custom-registered renderer) in one `data-agent-element="tool-call-<use.id>"` (role `region`)
    element — added at the single dispatch point every branch already funnels through, so no
    individual card variant's own markup changed. The collapsed-by-default accordion detail (args/
    result JSON) sits inside this tagged element, not gated behind expanding it: `textContent` (what
    the `page.*` DOM driver actually reads) is layout-agnostic, so the full detail is readable whether
    or not anything has been clicked open.

- 3fe4d14: Add compatibility regression fixtures for legacy inline image results, media-only saved events and delegated echo notes; runtime behavior is unchanged.
- 8ff5653: Add `createDaemonAttachmentUploader`, so composer drag-and-drop is one line instead of 160.

  `ChatPane` has always gated its drop target and file picker on `uploadAttachments` being supplied — but
  supplying it meant writing the client half yourself: a bounded-concurrency worker pool that preserves
  input order, per-turn quota accounting, abort and timeout plumbing, and cleanup of files that already
  landed when a later one fails. Every host would write the same ~160 lines, and the ordering and
  cleanup details are exactly the ones that get skipped.

  ```tsx
  <ChatPane
    transport={transport}
    uploadAttachments={createDaemonAttachmentUploader(daemonUrl)}
  />
  ```

  That talks to `@jini-ai/http-kit`'s `POST`/`DELETE /api/attachments`. Pass `''` when a dev-server proxy
  already forwards `/api` from the page's own origin. `maxAttachmentBytes`, `maxAttachmentCount`,
  `maxBatchBytes`, `timeoutMs`, and `concurrency` are all configurable and all default to the daemon side's
  own limits, so the client's early rejection matches what the daemon would have said anyway.

  Client-side quotas are a courtesy, never the boundary — telling a user their 400 MB video is too large
  before the browser streams it, not after. The daemon re-derives every one of them.

  Two behavioral notes for anyone porting hand-rolled code onto this:

  - **The request always sends `content-type: application/octet-stream`**, not `file.type`. The daemon
    sniffs the real kind from the bytes and ignores the header, so forwarding the browser's guess buys
    nothing — and breaks real uploads: a dropped `.json` file arrives as `application/json`, which an
    app-wide `express.json()` on the daemon then claims, draining the request stream before the upload
    route can read a byte.
  - **Batch accounting is per uploader instance**, not module-global, so two panes pointed at two daemons
    cannot consume each other's per-turn quota. Reservations are rolled back on failure, so a retry of a
    failed turn is not refused for quota it never actually used.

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

- 0c247a8: Fix visitor chat streaming announcements, resumed focus, frame batching, persistence and lazy mount/retry handling. Document the additive A2uiSurfaceCard registry prop for host validation and rendering.
- e16a907: Clear floating-point noise in displayed costs, reconcile resumed counter resets and revisited sessions, and expose reported output tokens to assistive technology.
- ea8d883: Release modal semantics when focus leaves chat, announce bounded rendered reply text, and retry opening without reloading mounted assets.
- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10

## 0.6.7 — 2026-10-22

- 2026-10-22: Memory fixes (durable run store reads its own row, ledger parses events once), shared settings segmented control, Slack token rule restored, coverage.

## 0.6.6 — 2026-10-16

- Staged attachment rows sit 8px apart so the top row's remove target stays 44px (4884cf15).
- The Done line for tokens-only runtimes uses run timestamps and the known total (9fd89d41).
- An unknown tool on the read-only gateway points the model to discovery, never a mutation 409 (75d37c32).
- A run that could not continue says why, and a wait for the owner is never reported as "no progress" (13e90536).
- The model picker shows the default model by name, not its raw id (6b4b613d).

## 0.6.5 — 2026-10-15

- Durable recovery no longer gives up on a finished CLI turn (8c6acfea): a saved successful Claude CLI `result` line carries `modelUsage.contextWindow`, which matched the context-limit pattern case-insensitively, so a dropped stream or restart ended the answer with "The assistant could not continue this answer" instead of continuing it. The pattern now requires a separator, and attempt diagnostics skip successful CLI result lines (`type: "result"`, `is_error: false`).
- `recover()` logs one `[durable-recovery]` info line per decision (9cc967cd) with runId, trigger, probe, decision and failure class only; `logger` is an optional injectable, default console.
- On phones and touch screens the attachment preview's Close and previous/next get 44px tap areas (3b6a5480); desktop is unchanged.

## 0.6.4 — 2026-10-15

- Image preview steps through a message's or the composer's images (2444ac4d): clicking a sent image or a staged chip opens the preview; with more than one image, previous/next buttons (bottom-right) and the arrow keys step through them; Esc or a backdrop click closes it and focus returns to the thumbnail. Staged chips show a thumbnail, labelled "Image" when the name is only a content hash.
- The staged attachment tray shows two chips per row (eef66b2e): chips cap at half the tray (max 290px), so four show before the 88px tray scrolls. Chips in the pinned-context zone keep their full-width cap.
- On phones and touch screens the staged chip's remove button gets a 44px tap area (660cb9fd); chip and button sizes are unchanged.

## 0.6.3 — 2026-10-14

- A failed MCP bridge ends the run once with its own message (e350056c): durable recovery no longer retries `MCP_BRIDGE_UNAVAILABLE` runs until the budget runs out and then shows the generic "could not continue" notice; the run is finalized with the bridge failure's exact text.
- The composer accepts file drops while a run streams (7c3d57a7), matching the attach button and paste; the drop gate (`isChatPaneFileDropEnabled` in `rules.ts`) blocks only on a missing uploader, a disabled/agent-less pane, or an upload in progress.
- Rides along: a regression test for the lone composer send button (3516cc04).

## 0.6.2 — 2026-10-13

- A lone composer send button stays at the footer's end (b1d7a7b7): a host with no attach or accessory controls (a public visitor chat) left the send group as the footer's only child, so `space-between` put it at the bottom-left; `margin-left: auto` on a first-child send group keeps it on the right, as in the admin composer.
- Rides along (094de0bb): the assistant transport declares the minimal per-turn execution input it reads instead of importing `@jini-ai/ui`'s `ExecutionConfig`; `CHAT_BUBBLE_STYLE` moves to `src/contracts` (the lazy loader re-exports it); the React barrel exports `UserTextRedaction`; history-tools types its risk map as a `ReadonlyMap`.
- Comment scrubs and two refreshed tests, no behavior change (8e508fb6, fb28c5a4).

## 0.6.1 — 2026-10-13

- Owned renderer registries: `createToolRendererRegistry` / `createExtEventRendererRegistry`, optional `JiniChatProvider` props `toolRendererRegistry` / `extEventRendererRegistry`, and `registerMcpUiSurfaceRenderer({ registry })`. The global register/get/clear functions keep working against a compatibility default. A stale unregister handle no longer removes a replacement registered with the same callback.

## 0.6.0 — 2026-10-13

- Remove Recharts peer/dev dependencies. Legacy chart wire components now use the neutral UI host with a styled table fallback; require the extracted UI ^0.5.0 so older built-in Recharts imports cannot leak into a clean consumer.

## 0.5.6 — 2026-10-08

- Desktop 0.1.13 release fixes: see commits a2659d24 (admin), 5695a7c3 (chat, agent-runtime), 8ad4ac5c (devops).

## 0.5.5 — 2026-10-08

- Host clean-up release: code the first host moved into Jini, plus the Jini clean-up (see the commit log).

## 0.5.4 — 2026-10-06

- Prompt history in the composer: ↑ with the caret on the first line recalls earlier sent messages and ↓ on the last line walks forward; the first ↑ stashes the current draft (empty or not) and ↓ past the newest entry (or Escape) restores it exactly. Recalled entries are never mutated; consecutive duplicates collapse. New pure `createComposerHistoryState` / `transitionComposerHistory` / `composerHistoryKeyAction` / `mergeComposerHistory` / `normalizeComposerHistory` (core) and `createBrowserComposerHistoryStorage` (react, a `ComposerHistoryStoragePort` default). `useComposer`/`ChatPane` take `historyScope`, `historyStorage` and `historyMessages`.
- Durable runs: new `recoveredRunEvents` (core) projects a recovered run's saved events so a continued answer completes the same message; a run notice shows only on a real resume.
- Message attachments: the transport sends each message's own attachment refs, and attachment chips keep their kind across reloads.
- Requires `@jini-ai/protocol` ^0.4.1.

## 0.5.3 — 2026-10-06

- New `createLastConversationStore({ scope }, { storage? })` (react): remembers one conversation id per caller identity under a versioned localStorage key (`jini.chat.last-conversation.v1.<scope>`); corrupt or foreign entries read as nothing remembered. Selection stays host-owned.
- Restored staged attachments keep their upload batch: the draft cache records the batch id beside each conversation's attachment references, and `useChatPane` resumes that batch on mount and on a conversation switch, so a second attachment after a remount no longer fails the turn ("Attachments must belong to one batch").
- A display-only A2UI surface (`surfaceProperties.displayOnly`, e.g. a drawn chart) no longer reads as "Waiting for your answer above".
- A run held on an open form reads as waiting, not working: new `isAwaitingAnswer`, passed to ext event renderers as `awaitingAnswer`.
- One row per delegated tool call: `isDelegatedWrapperToolName` covers both delegated gateways (bare or `mcp__<server>__`-prefixed) and `foldDelegatedWrapperCalls` drops a wrapper call once its canonical call exists (`useToolTimeline`, `ToolCard`).
- Markdown: `[label](url)` links render (relative and parenthesized URLs, unsafe schemes kept as text, off-site links open in a new tab); intraword underscores never open or close emphasis.
- A late scroll event no longer unsticks the transcript from the bottom; only a move up does.
- Requires `@jini-ai/agentic` ^0.4.2 (`displayOnlySurfaceIdOf`).

## 0.5.2 — 2026-10-05

- `useChatPane` holds a draft typed for a question that has since closed (answered elsewhere, expired, or refused with `'not-pending'`): `send` shows the `'not-pending'` notice instead of queueing it as a new paid run. Only clearing the draft or the new `sendAsNewMessage()` (the notice's "Send as a new message" button in `ChatPane`) lets it out as an ordinary turn. New pure `findAwaitedTypedAnswerId`.
- A delivered typed answer clears the composer only if its text is unchanged, so a correction typed while the host answered survives; a delivery settling after `reset()`, a conversation switch or unmount changes neither the draft nor the notice.

- `ChatPane`/`useChatPane` accept `deliverTypedAnswer`: text typed while the running agent holds a question card open (a surface whose tool call has not returned) goes to the host instead of the queue. `'delivered'` clears the draft; `'not-pending'`/`'failed'` (or a throw) keep the draft, show a notice (`typedAnswerNotice`) and never queue it, so a closed question can no longer turn an answer into a second paid run. New `createTypedAnswerPoster` posts `{toolName, params: {__typedAnswer}}` to the MCP-UI tool-call route (202 delivered, 409 not-pending). Omitting the prop keeps today's queue-while-streaming behavior.

- `McpUiSurfaceCard` counts down a card's answer deadline (`MCP_UI_EXPIRES_AT_META_KEY`) under the live frame ("Expires in {time}", `role="timer"`) and closes it as "This question expired" when the deadline passes; a card answered in time still reads "Answered". New `useSurfaceExpiry` hook with an injectable `SurfaceExpiryClock` (card prop `expiryClock`), and pure `describeSurfaceExpiry`/`formatRemainingTime` in core.

- A user's own send or retry re-sticks the transcript to the bottom even when they had scrolled up to read history (`MessageList`; scroll rules move to `useMessageListAutoScroll`).
- The `@jini-ai/db` peer range is `^0.2.0 || ^0.3.0`; chat uses only db's kernel and store entries, which 0.3.0 leaves unchanged.

## 0.5.1 — 2026-10-04

- Internal `@jini-ai/*` dependencies are caret ranges (`workspace:^`) instead of exact pins, so a host on `@jini-ai/agentic` 0.4.1 or on a newer patch resolves a single copy without an override.

### Also shipped in 0.5.1 (was listed under Unreleased)

- Type store fixtures with the shared storage kernel and chat contracts, including host-owned tables;
  align construction, reopening, paging and message fixtures with current API shapes.
- Declare jsdom and better-sqlite3 development types for package-wide test compilation.

- Update the A2UI chat renderer and its catalog fixture to the agentic/UI object-argument APIs.
  Supply the shared system clock and preserve the existing action-ID sequence and timestamp format;
  adapt interpreter unsubscribe to React cleanup without type assertions.
- Include tests in package typechecking; align capability/barrel calls, run-event fixtures and the
  finalizer's asynchronous daemon mock with their current contracts.

- Remove the unexported MCP-UI proof of concept, its fixtures and tests, and the unused internal
  model picker with its tests. Neither directory was reachable from a public entry point.
- Exclude both directories' stale compiled output from distribution when rebuilding over an old dist.
- Drop chat's direct `@mcp-ui/client` and `@mcp-ui/server` dependencies; the live MCP-UI surface
  continues to use the shared UI implementation. Public exports and runtime behavior are unchanged.

## 0.5.0 — 2026-10-02

### BREAKING

- Browser fetch is injected; run activity/finalization use canonical ports and embed/browser surfaces are isolated. CSS imports remain side effects for bundlers.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

- Browser bridge/uploader fetch ports default to global fetch. Partial-upload cleanup now uses the injected uploader fetch; quick deadlines stay 15 seconds. Remove platform dependency and retain native timeout reasons.

- Adopt shared kernel contracts and preserve the module rationale in neutral documentation.
- Add run-event folding, injected run settlement and the optional AG-UI projection on isolated subpaths.
- Add opt-in embeddable chat composition, injected fetch/SSE transport, bounded browser session storage and host-controlled page actions on isolated subpaths.
- Convert public helper and compatibility factory argument shapes to required and optional objects while preserving transcript storage, ownership checks and renderer priority.
- Correct renderer priority and opt-in stylesheet documentation; retain the layout rationale with neutral provenance.
- BREAKING: replace the local finalizer Clock with core Clock.nowMs(); core/React helpers and ext-event slot-key callbacks take required objects.

- BREAKING: ChatStore methods use required argument objects; paging options move to the second bag. ChatHistoryMaintenance and ChatStoreFactory follow the same convention.
- BREAKING: SQLite/Postgres/PGlite factories use core `Clock` through `{ clock }` rather than `{ now }`; system-time defaults and SQL behavior are preserved.

## 0.4.0 (unpublished release candidate)

- Owner-scoped transcript adapters and paging live on store subpaths; the host supplies the migrated kernel.

## Unreleased

- Add neutral owner-scoped ChatStore, structured errors and bounded keyset pages.
- Add SQLite, embedded/socket PGlite and Postgres adapters over the same borrowed kernel SQL body.
- Preserve the eight-method ChatHistoryStore contract and existing stored schema/projection.

# @jini-ai/chat-core

## @jini-ai/chat 0.3.11

### Patch Changes

- `useChatPaneRuntimeInventory` polls daemon health only while the tab is visible. Hiding the
  tab clears the interval; showing it checks status once and restarts the interval. A tick is
  skipped while the previous status call is still in flight. Hosts no longer need their own
  hidden-tab probe gate for this hook.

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
  - @jini-ai/agentic@0.1.1

### C2 storage ownership

- Added `./store/legacy` and `./store/legacy/sqlite`; preserved sync local project chat CRUD and schema.
- Retained the original owner-isolation suite on the concern adapter after draining the old package.
