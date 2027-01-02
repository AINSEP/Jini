## 0.7.71

- Keep a resumed session on its saved model. In CLI parity mode, `resumedModelId` now reaches the CLI when `resumedModelWasDefault` is set too. With an explicit `reasoning`, a saved model that the CLI no longer lists is kept instead of refused.

- Resume a session when the CLI lists no models, without switching its model.

  - Pass the `model` a session's launch returned as `resumedModelId`. `default` resumes on the CLI default, and any other id is kept.
  - With nothing saved, the model is read from the CLI's own record: Codex's thread index, or the `requestedModel` of a Claude Code transcript.
  - If neither names a model, the launch is refused with `ResumedModelUnknownError` and the code `AGENT_RESUMED_MODEL_UNKNOWN`. Before, the daemon reported `AGENT_MODEL_UNRESOLVED` for this. A host can start a new session with the chat history.

- Settings routes: HTTP Kit and CMS now share one resume rule, error table, stream header set and protected-namespace check from `@jini-ai/core/settings`. HTTP Kit's live stream accepts `afterRevision`, sends `settings-resume`, treats an empty `Last-Event-ID` as no position, survives a brief poll failure, and takes an optional `writeFence`. CMS settings routes answer 503 while settings cannot start, and fixed sentences instead of an error's own text. Chat stores: every chat store now prepares messages the same way, through `@jini-ai/core/chat-storage`. The legacy SQLite store gains `createMessageEventAppender` for streamed replies, and the daemon's JSON and SQL conversation stores take the same preparation options as the chat stores. Stored schemas are unchanged and old rows still read. Markdown: chat and UI share one link rule from `@jini-ai/core/text` (UI still accepts `./` and `../`), and saved-memory previews open links in a new tab and keep table cells with backticked pipes whole. PDF and Word text: CMS and the file processor use the same PDF.js options and missing-package check. CMS reads Word files in the same worker, with the same size, time and memory limits, as the file processor. An app that bundles CMS must ship the `mammoth-text-worker.js` file beside the adapter. Spreadsheets: saving and exporting an XLSX file run the same checks as opening it. Validation rules over very large ranges are kept as ranges instead of being expanded cell by cell. Images: slide pictures, generated images and theme pictures take their type from the shared signature check, so GIF, WebP and AVIF are no longer labelled JPEG or PNG. Widgets: admin and CMS share the media editor rules from `@jini-ai/core/media-content-rules`. Agent harness: effort checks, model details and OpenCode setup share one cached model catalog. A run still continues when the catalog cannot be loaded.

- Record failures as they happened.

  - A request can say that it failed after a good status, or that an error status was expected, and can give its own outcome label.
  - A provider attempt that the run got past is saved as recovered.
  - A reported program failure keeps its exit code, signal and redacted stderr, and the SQLite trace saves them.
  - Cancelled work is no longer also reported as an error.
  - A resumed run records its new attempt as a trace linked to the first, and run events name the request that started the run.
  - The browser port announces lost events again when the batch that announced them was not accepted.
  - The SQLite log store counts and reports a record it cannot store instead of throwing, and keeps the first error when a rollback also fails.

## 0.7.70

- Allow assistant hosts to supply a confirmation delegate. Refuse calls requiring confirmation immediately when the host cannot ask.

- Record the native completion event and masked, shortened error text for each failed child thread in the existing tool trace. Trace destinations keep their configured error text policy.

- Allow new CLI runs with tool restrictions or an explicit effort to use the CLI default when discovery cannot identify it.

- Allow a durable host card store to close interrupted confirmations on startup and reject late answers.

- Publish metadata-only Codex image completion events for exec and live runs.

- Separate live chat identity and session contracts from process launch so event handlers can use them without loading the registry.

- Keep live turns serialized when the last waiting message is cancelled.

- Record helper exits with start and stop information. Apps can pass an observability port to runProgram or use startProcessTrace with an existing launcher. MCP sessions can read a fresh traceparent for each request. Trace reads and span exports include result and reasonCode while retaining existing outcome fields. AI traces identify recovered and terminal failures.

- Use TSX for admin examples, supply required panel and host options, and show typed callbacks for conversation references and tool confirmation.

- Let Claude choose its own effort when the launch specifies neither a model nor an effort.

- Share error locations and live wire types without requiring the full session and launch modules.

- Keep masked tool diagnostics and matching HTTP references, mark rejected calls as failed and signal store close failures. Bound interrupted reply recovery, show draft slugs as text and guard term and newsletter edits against stale versions.

- Preserve underlying read, parsing and validation failures without changing public messages. Reserve room for cause codes and locations when recording long stacks.

- Bound live chat shutdown by the host deadline and keep peer storage open until worker shutdown succeeds.

- A host can start OpenCode in a private config home with full access: `permissionMode: 'bypass'` with `openCodeIsolatedProviders`. A tool that is on runs, one switched off or named in `disallowedTools` is denied, and deletes still wait for the approval card.

- Use the selected OpenCode provider’s opted-in environment key for model validation and chat runs, including private configurations.

- Keep writes to the same item in order while independent calls continue during confirmation. Hosts can identify resources for opaque tool inputs with writeKeys.

- Record ownership of temporary launch directories and remove abandoned directories at daemon startup when the process identity can be checked.

- Surface a quiet OpenCode stream error before the inactivity timeout.

- Keep reported currency and token totals through chat replay, reconcile session snapshots by unit, and count repeated result IDs once.

- Add Responses provider tool turns and allow hosts to include a supported retired agent ID in their inventory. Export attachCliSession for replay and cleanup of terminal streams.

- Pass the run ID and tool input as operation when presenting a SQLite confirmation. Use resumeOperation for both live and restarted dispatch. Only the matching confirmed operation can be claimed, even across connections.

- Keep the incident label alongside masked handler frames in host diagnostics when a tool fails.

- Read RSS, Atom and JSON feeds with guarded conditional requests and routine deduplication.

- Use generatedMediaOwnerRef when generating media and readGeneratedMedia with the task ID to retrieve completed output bytes for the same app and run.

- A definition can set `keepsSavedModel` to keep a saved model id while offering no free-text entry. It is reported by detection, the inventory and the daemon's agent list, and replaces a check on one agent's id. `validateRuntimeSelection` takes an optional `savedModelId`. With a live list, a newly chosen id that is not on it is refused and the saved one stays valid; the CMS selection write passes it.

- Persist owner-approved site folder reads and apply them at folder-limited launch.

- Preserve private startup causes without changing the enumerable launch failure fields or loading session coordination from HTTP.

- Preserve structured startup failures through agent launch and protocol attachment. Save the failure on the terminal run even when the error event cannot be delivered.

- Keep masked handler stacks and causes in tool incidents without changing the text callers receive.

- Keep the caller's incident text in the saved tool diagnostic alongside the masked handler stack and causes.

- Opt into JSON Schema output checks with field-only diagnostics and saved-write notices.

## 0.7.68

- The delete approval check now looks at shell and file-write access as well as personal MCP, so a full-access run that has no way to show a delete approval card is refused when any of them is on, unless the user has waived the card.

- `approvalToolHandler` takes two opt-in options, also as `HumanConfirmSpec` fields. `timed` gives a run-bound card the normal idle and maximum lifetimes, keeping its run lease, receipts, abort and revoke. `keepHostCopy` keeps the host's card title and description when the assistant supplies its own, on single and batched cards. Both are off by default.

## 0.7.66

- Agent harness turns can keep one engine session per chat, carry images and text files, take step and cost limits, send the agent's questions to the host, ask before tools delete, pay, or send or post to other people, take the host's system prompt, and set a reasoning effort. Stopping a turn or disposing the agent also ends an OpenCode server that is still starting, and `env` sets that process's environment. `listModels` and `getModelInfo` describe models before an agent exists. The BYOK turn accepts the new fields. `AskChoiceQuestion` now lives in `@jini-ai/core` and is still exported by `@jini-ai/mcp`. `@jini-ai/agent-runtime/harness-hooks` also exports `listProviderModels`.

- Member delete, disable and enable, export revoke, and newsletter subscription create and import no longer wait for a prompt nobody can answer. They now set `confirmationNeedsDelegate` beside `requiresConfirmation`: an executor with an `ExecutionDelegate` asks as before; one without runs the call, and `applyApprovalPolicy` shows the one card for a class the host asks for (and takes over the delegate's question, so there are never two).

- A page that claims capabilities by prefix (such as `admin.`) now receives every allowed capability under that prefix, instead of having the claim dropped.

## 0.7.65

- Preserve saved tool grants. Ask before sending subscription confirmations, managing member access, and deleting shared exports.

- A converted upload is held to the same per-file byte cap as the original: a copy over the cap is refused as too large and not stored.

- Payment card numbers are now masked in recorded tool results, run failures, native tool events and saved tool history, while email addresses, phone numbers and ids stay readable. A card is also masked when its expiry date or security code follows it, and very long JSON results no longer overflow the card scan. New: `redactStandaloneCardNumbers` for this stricter card check (`redactCardNumbers` behaves as before), the `redactCards` redaction option, and `createHelperProcessSupervisor` to restart a helper process with backoff and a retry limit.

- Route native OpenCode shell and patch deletes in ACP sessions and standalone runs through the existing delete approval card. Other tool calls continue under OpenCode's configured permissions. Require the delete approval hook to be ready before a managed chat turn starts.

- `page.batch` now lists only the step tools the attached browser tab serves.

- `@jini-ai/core/primitives` exports `exponentialBackoffMs`, used by the retry delays in these packages. Delays are unchanged.

- AVIF attachments: pass `convertImage: convertImageForModels` (from `@jini-ai/file-processor/metadata/image`, needs `sharp`) to the attachment routes to store AVIF pictures as JPEG or PNG, which the assistant can open. A picture that cannot be converted is refused with a message asking for a JPEG or PNG. Without a converter the file is stored as before and the assistant is told to ask the person for a JPEG or PNG.

- Recognize additional host-defined terminal events for SQLite run restoration and stored run retention. Hosts can pass `terminalEvents` when creating the event log, then use the existing age and size retention options for those runs.

- Use call arguments and browser steps when evaluating tool approval cards.

## 0.7.64

- Keep the browser origin and current route pattern on recorded window errors. Recognize retained window errors whose recorder only saved the operation. Join tool failure reports to their AI trace receipts, retain the tool name, and omit recorder-generated stacks. List different recorded error messages in distinct groups.

- The agent plugin preflight route now passes the host's optional `pinRefusal` (why a picked plugin cannot load) through in both the legacy and offer answers. The key is absent when the host gives none.

## 0.7.63

- Export `sliceWholeChars` and `sliceWholeTail`, which truncate text without splitting a surrogate pair.

- Log two failures that were lost before: a remote tool surface that could not be delivered, and a tool error whose result could not be recorded.

- Apply the host approval policy to plugin contribution tools: `attachPluginContributionTools` accepts `applyApproval`, `registerEnabled` passes it on, and deleting and paying tools always ask once. A scheduled paying call to such a tool shows only the payment card.

## 0.7.62

- `chat.select_agent` runs without a confirmation card by default. Hosts that want one set `requireAgentSelectionConfirmation: true`; a capability that declares `requiresConfirmation` itself is still gated. The frontend session header names are exported as `FRONTEND_SESSION_HEADERS`.

- Behaviour change: a Claude or Codex run with full CLI access and the person's own MCP servers on is now refused with `DELETE_APPROVAL_UNAVAILABLE` when the host passed no approval port, because nothing could show the delete approval card. Both are on by default, so this covers runs that state no permissions. Pass `nativeDeleteApproval` (on `createLocalNodeDaemon`, pass `approvalCards`), or report the user's card-waiver setting through `readAgentBehavior`.

- Routines take new host options: a `paused` refusal for `runNow`, `createdByKind` on `create`, `logOriginalErrors`, and on the routine tools `confirm` (which cards open), `markAgentCreated` and `message` (words tool results). Defaults are unchanged.

- Start-up timing now splits the provider wait into `stream.cli-startup` (spawn to first CLI output) and `stream.model-wait` (first output to first response).

## 0.7.61

- Runs that say nothing about permissions now get all their tools: `AgentExecutor` defaults to `permissionMode: 'bypass'` with full CLI access. Pass `permissionMode: 'restricted'` or `cliParity: false` to limit a run. Turning built-in tools off still applies, and approval cards still ask.

- Tool policies now allow by default instead of refusing every call until a host opts in.

  - `daemon.db.inspect`, `daemon.db.verify` and `daemon.db.vacuum` run by default and are no longer marked
    host-only (pass `exposeToModel: false` to mark them). `denyAllDaemonDbPolicy` switches them off.
  - Page actions (`createFrontendCapabilityRegistrations`, `createFrontendControl`) are allowed by default.
    Capabilities that ask for confirmation or in-page approval still ask.
    `denyAllFrontendCapabilityPolicy` switches them off.
  - `deploy.publish` is allowed by default and asks a person before it publishes.
    `denyAllDeployPublishPolicy` switches it off; a host that passes its own policy is unaffected.

## 0.7.58

- Give unstructured ACP run failures the stable code `ACP_AGENT_FAILED` and retain the agent's message.

- Supply the whole Agent permissions (Full CLI access) connection. `@jini-ai/agent-runtime/agent-permissions` holds the switches, their all-on default and the run options they mean, and `useAgentPermissions` in `@jini-ai/chat/react` connects a host's `load`/`save` store to the chat settings dialog. `createAgentPermissionApprovals` in `@jini-ai/mcp/federation/approvals` turns on both approval cards over a host's confirmation-card port: personal tools that spend, post, send or delete, and native deletes. A run can now carry its own approval cards (`approvals` on `AgentExecutor.run`), or say it is `'unattended'`: it then takes no live session for a card and does not get the person's own tools. The eight switch names are exported as `AGENT_PERMISSION_LABELS`.

- A declined confirmation in BYOK mode is now reported as a denial, not as a mode that cannot ask.

- On Windows, a Claude Code install launched through a `.cmd` shim now gets a live session, so the delete approval card is shown instead of the run being refused. The shim quoting also keeps backslashes that come before a `"` or `%`.

- When boot closes an interrupted run, the configured reporter records the interruption and the run keeps its reference. The chat shows a plain interruption notice and keeps the reference in the diagnostic details.

- Live chat reuse requires a trusted chat identity. A CLI session ID on its own no longer counts as a live chat principal. Pass liveChat or its legacy warmChat alias to opt in.

- A slow or failed CLI `--help` check no longer marks flags as missing and blocks every reply. The flags stay unknown, the next run checks again (15 s limit), and the live session is still started with the delete approval card. A run is still refused when the card can not be wired and `allowDeleteWithoutApproval` is off, and the refusal now states the real cause.

- Allow hosts to record a timing summary on completed runs. Assistant replies keep the summary alongside the saved transcript.

- Return `replaced: true` in the response when POST /api/memory explicitly replaces an existing note.

- A mid-run message no longer refuses more than 10 attachments itself; the attachment store's `maxAttachments` decides.

- A run that can not show the native delete approval card is still refused, now with a message that says why (`DELETE_APPROVAL_UNAVAILABLE`). A new agent behavior switch, `allowDeleteWithoutApproval` (off by default), lets the user run it one-shot instead; the chat then shows a `native_delete_approval_unsupported` notice. The assistant can change the switch only through the user's confirmation card. A host that builds `AgentBehaviorSettings` itself must add the new key.

- Retain masked native failure diagnostics, observed child-thread outcomes, and the reason a watchdog or host shutdown ended a run.

- A `page.batch` call with a failed step is now flagged as a failed batch instead of showing as done.

- `page.batch` no longer stops at 10 steps. Hosts can set `maxBatchSteps`.

- Let hosts opt in to recording a Stop request in the run event stream.

- Keep explicit provider token totals in saved replies and model traces. An ambiguous zero from a runtime that uses it for missing prices remains unknown.

- Let a scheduled command approval distinguish a decline from an expired approval.

- A run that passes an approval port as `undefined` keeps the executor's own port, as documented.

- A host can set `federationRefresh` so the stdio tool bridge picks up federated tools its run may call after it started, and sends `tools/list_changed`. It is off by default.

- Add an opt-in, run-credential-only route that names the federated tools a run may already call, so its tool bridge can notice servers connected mid-run.

- Scheduled actions can bind a tool and destination while allowing selected content fields to change, up to an approved call limit per run. The shared schedule form shows the content setting, which defaults to on. Turning it off makes changed input require approval again. Scheduled payments with these grants require a spending cap and separate approval for each payment.

  Host steps

  1. Pass `routineToolContentPolicies` to `RoutineService` for each eligible tool. Supply its explicit destination fields in `targetFields` and its content-only fields in `contentFields`. Include a tool only if its destination is determined by the fixed inputs across all approved calls.
  2. Show the shared schedule form or bind your schedule editor to `grants.allowContentChanges`. Treat an absent value as on. Preserve the value when editing other grants.
  3. Propose `varyingContent: { fields, maxCallsPerRun }` on each eligible approved action alongside the tool ID and complete reference input. Show the fixed destination, fields that may vary and the call limit before granting approval. Forward the same `actionGate` and `spendGate` on the scheduled run's `RunRef` for each call, including delegated calls and legacy run handlers. Supply a spend ledger for durable payment caps.

- Agent instructions no longer forbid Bash, shell commands or scripts for attachments, saved tool results or waiting.

- SQLite databases that Jini opens now run at `synchronous = FULL`, so the last commits survive a power cut or an OS crash (better-sqlite3 runs WAL at NORMAL). It costs about 0.3 ms per commit on a laptop SSD. The local daemon stores the level as an app setting, `GET`/`PUT /api/settings/sqlite-durability`, and `createSqliteDurabilityRegistrations` gives the agent the same switch.

- An agent that cannot receive images, including Antigravity, is now told that attached images were not delivered.

- A tool result with audio or a resource link now leaves a short note for the model instead of looking empty.

## 0.7.55

- Report `ACP_AGENT_FAILED` for ACP errors that have neither a structured code nor process evidence. Keep the agent’s message and the usual failure redaction.

- Scope discovered page tools to the live attachment for the run. HTML-backed page reads point to the saved source reader, and unavailable tool results tell clients to discard the old ID and obtain a result from the current run.

## 0.7.54

- Add `RunLifecycle.dropStoredRuns({ endedBefore })`, which permanently removes the stored events of runs that ended before a given time. It is never called by default. Runs that are unfinished, still in memory or inside the retention window are always kept.

- Restore only recent and unfinished runs at start-up. A restart used to read and parse every stored event of every run the log had ever seen, then forget the ones past the retention window. The SQLite event logs now offer `listRunIdsToRestore({ endedBefore })`, and `rehydrate` uses it to leave those runs unread. Nothing is deleted, and a log without the method works as before.

- Give tool search more weight to authored intent and exact vocabulary fragments, keep relevant plugin guides from dropping behind three competing tools, and restore audit search terms.

## 0.7.52

- A host can name its MCP tool server in a CLI settings file that other apps share (Antigravity). The new `mcpServerName` executor option sets the name the run's permission grant is written for, and `createInheritedMcpPreparation` takes the matching `serverName` option for the registration. Both default to `jini`, so nothing changes for a host that sets neither. `assertMcpServerName` is the shared check.

## 0.7.51

- Show unavailable tool server notices once per assistant session and server. If a server is admitted again, a later failure can show a new notice.

- A model turn now records `firstEventMs`, the time to its first thinking, text or tool event, so a turn that thinks or calls a tool first no longer looks silent until it writes. AI runs show it as "First activity" beside "First text" (formerly "First reply"). `ttftMs` is unchanged.

- Allow a host to list deleted schedules from a scoped SQLite routine store before erasing retained personal text.

- Show the long-chat notice using measured context occupancy when the runtime reports it. Keep the measurement separate from billed input tokens.

- Only use an input count for the long-chat notice when it measures a single call. Older saved counts with unspecified scope no longer trigger false notices.

- The long-chat notice and the context warning no longer read a reply's summed input count as the size of the chat. They use the last model call's size where the agent reports it (Claude, live Codex) and stay quiet where it does not. Token totals and costs are unchanged.

- A failed call's output is no longer saved or exported as its error message. Traces keep error text only when its source marks it as an error message. A tool result carries the new `errorMessage` field for that; without it a failed tool call keeps its class, stage, sizes, name and times but no text. For Gemini CLI tools only the file, search and shell error types carry their message; any other type carries only its type name. A run error whose message is a raw response body, reply text or process output is marked `messageIsOutput`, and that text is saved only under full capture. Error messages kept below full capture are at most 512 characters. A provider's own error message can still quote part of a prompt.

- Failed AI runs appear in the error list at default capture. Every failed run is saved as an error with its code, status and exit code, plus its message where error text is kept. A run whose error was reported under an incident id shares one row with that report. A destination with less than full capture no longer receives output that a full-capture destination keeps, and every error message it receives is at most 512 characters. Process output (stderr) is never used as a run's error message, and the local trace file saves text marked as output only as a label below full capture. Known limits: a run that fails before its process starts keeps only a general cause, and can show as two rows (a fix is planned for the next release). A host that calls `reportError` for a run failure without putting that error ID on the run's error event also gets two rows.

- A failed agent run keeps the exit code its process reported (`AGENT_EXIT_<n>`) when the runtime named no more specific cause. A signal name that the operating system does not know is left out of the failure record.

- A large tool result no longer holds the host while it is masked for the saved event: the event loop gets a turn about every 20 ms, with the same masked output. `@jini-ai/core` adds `redactValueInTurns` and `redactSecretsInTurns`. The caller supplies their `turn`, so core holds no timer.

- Carry tool-vouched record identifiers in structured validation errors, with bounds and secret checks. Keep error messages subject to normal redaction.

- `parseToolExecutionLine` drops record ids unless the caller says the peer is authenticated.

- A version conflict that names record ids is reported as a conflict again, not a plain bad request, and the ids still reach the caller.

## 0.7.50

- The frontend-session owner gate now tells the host's error sink which check refused a resolved owner (no bind token, wrong token, or wrong owner). A request with no owner is not reported. The HTTP response is unchanged, and a refused request still never settles a waiting call. `FrontendSessionRegistry` gains an optional `sessionRefusal` diagnostic.

- A read-only run's tool catalog keeps the unaudited start-up lookup, filtered like `describe`, so publishing its start-up tools no longer adds describe calls to the tool-call history. `describeForStartup` now accepts the same optional inputs as `describe`. The audited tool catalog (`withToolCatalogAudit`) now passes `describe`'s options to its source and keeps the source's start-up lookup. A run's tool catalog narrows a namespace overview to the caller's visible tools, so a read-only run sees the overview with its allowed tools instead of losing it.

## 0.7.49

- Show each approval card of a batched call with its own outcome, also after the chat is reloaded. A card from an older chat that cannot be matched to an item reads "Cancelled" only when that is certain, and "Done" otherwise.

- `GET /api/agents` and the rescan now send a retired runtime when its row has a `retiredReason`, so the picker can list it with that explanation. Retired runtimes without a reason are still left out.

- The tool-call history no longer gets one `describe_tool` entry per tool when a run starts. Those reads come from the server publishing its startup tools, not from the model. `ToolCatalogQuery` has a new optional `describeForStartup`; descriptions the model asks for are still recorded.

- Return typed version conflicts to delegated tool callers with instructions to read the latest record before retrying.

- For note stores without `createEntry`, `POST /api/memory` now runs one create at a time per store, so two creates of the same name no longer both succeed. It also refuses to write to an ID that the store's index lists but the store cannot read.

- Refuse duplicate note creation with HTTP 409. Set `replace: true` to deliberately replace an existing note and receive HTTP 200.

- Protect renamed notes when their old name is used again, including with legacy note stores.

- Include the success status on output-limit end frames so older clients recognize a completed response.

- Let daemon tool registration log and quarantine individual unclassified tools. Runtime domains can opt in with `skipUnclassified` while strict checks still fail by default.

- A delegated tool call cancelled because the run was stopped, or had ended as cancelled or succeeded, is no longer recorded as a server fault. The route answers `409 CONFLICT` with a plain message, still including any facts from `recoverInterruptedTool`. A cancellation while the run goes on, by the inactivity watchdog (unless it closed an already answered run), or in a failed run is reported as before. `delegatedToolErrorDisclosure` now also returns `redactRecoveryMessage`, the redaction used for those facts. A host that passes its own `describeInternalError` should pass `redactRecoveryMessage` too; without it the describer's words stand in for the facts.

## 0.7.48

- Tag new pagination cursors for the list that issued them and reject cursors tagged for another list. Existing untagged cursors can still resume pagination during an upgrade.

- Resume slow-run notices when personal tool approval times out, is withdrawn, or receives an answer.

- Tools can look up names for the owner's confirmation card. A failed or slow lookup keeps the existing description and the approved input stays unchanged.

- Allow guest cleanup of ownerless uploads on hosts that also support authenticated uploads. The disk store reports how many attachments it removed.

- Connect `ChatPane` to a daemon in one call.

  - `@jini-ai/chat/react`: `createDaemonChatPaneProps` (and `createDaemonRuntimeAccess`) supply `runtimeAccess` and `uploadAttachments`, with `overrides` and `omit`. A failed agent listing keeps the server's text, code and request ID, and a 401 or 403 does not read as offline.
  - With the new `isDevMode` prop, `ChatPane` warns once per mount about control props that are missing. Pass your bundler's dev flag, for example `import.meta.env.DEV`. List the ones left out on purpose in the new `omittedControls` prop.
  - `@jini-ai/daemon/http`: `chatPaneRoutes` returns the agent, liveness and attachment routes, each behind the required `requireAuth` hook, with the upload owner from `ownerIdFor`. Attachment lookup is not included.

- A failed Claude result now reaches the host as an `error` event with the CLI's own text, so a spent plan limit no longer shows only as an exit code. When the CLI says when the limit resets, the run's error payload carries it as `resetsAtMs` (epoch milliseconds).

- Codex token usage now describes the reply it is attached to. A live chat reply counts all of its model calls, not only the last one, and also reports `lastCallInputTokens`, which the context-size notices use. A resumed one-shot Codex run can only report totals that include earlier replies; its `usage` event is marked `includesEarlierTurns`, the reply shows the figure labelled as such, and it is not added to other replies' counts.

- Pause slow-run notices while waiting for a live delete approval.

- Trusted approval describers can look up normalized command arguments while confirmation cards continue to receive redacted arguments.

- Expose optional personal tool approval and schedule settings on the public executor.

- `createRunLifecycle` takes an optional `readExactSecrets({ runId })`: the values it returns are masked in a run's failure text, `finish()` reason, stderr events and MCP bridge probe output on top of the built-in patterns. If it throws, the run goes on, the failure text is left out and `onInternalError` hears of it once per run. While it is set, the end of a stderr chunk that could be the start of a secret is logged with the next chunk or when the run ends. Where failure text is cut to length, the word the cut broke is now left out too (`[cut]` when nothing else remains), and text is redacted before the final cut. The run log's head and tail limit on agent stderr no longer cuts through a word either. `@jini-ai/core/redaction` exports the cuts as `keepTextStart`, `keepTextEnd` and `dropBrokenStart`.

- Release the live turn and staged resources if the approval status cannot be written.

- Always-on chats no longer report a model or reasoning effort the launched process never received. `live_chat_status` now carries `notApplied`: one entry per requested setting the launch could not apply, with the code `LIVE_CHAT_MODEL_NOT_APPLIED` or `LIVE_CHAT_EFFORT_NOT_APPLIED` and a reason. ACP runtimes select over their protocol and are unchanged.

- Release an undispatched chat session when its awake status cannot be written.

- Ask before built-in browser actions when tool approval is enabled. Reading and navigation stay quiet. Site approvals last one turn, and uploads, scripts and shortcuts require a fresh answer.

- Hosts can supply a native delete approval port to review shell commands and file removals before execution. Directory grants expire with the turn, and external targets require review.

- Route one-shot render receipts separately from interactive surface answers.

- Claude live chats can ask before the person's own MCP tools spend, post, send or delete: pass `personalToolApproval` to `createAgentExecutor`, and `approvedSchedule` on a scheduled run so calls approved with the schedule are not asked again. No answer refuses the call. Launches that can not ask report a `personal_tool_approval_unsupported` status. Without the option nothing changes.

- When the host passes `personalToolApproval`, OpenCode runs now ask before the person's own MCP tools spend, post, send or delete. The runtime adds `ask` rules to `OPENCODE_CONFIG_CONTENT` without replacing existing configuration, and the daemon answers OpenCode's ACP permission requests from the port. No answer, a failing port or missing call arguments refuse the call. A run that falls back to `opencode run` can not ask: tools that need approval are refused, and the run reports `personal_tool_approval_refused`. Without the port nothing changes. Cursor and Antigravity are not supported.

- With `personalToolApproval` set, a Claude Code or Codex run that keeps no chat process (no chat, Always on off, a full or failed chat process) takes a live session for that one turn, so it can ask before personal tool calls. The process stops when the turn ends. If the session can not start, the run goes one-shot and reports `personal_tool_approval_unsupported`. Without the option nothing changes.

- A rendered visual is reported as drawn only when the renderer says so. Silence is no longer success.

  - The one-shot render tool now returns `renderStatus`: `drawn` or `table` (both `rendered: true`), `failed` (`rendered: false`), or `unconfirmed` as `{ delivered: true, renderStatus: 'unconfirmed' }` with no `rendered` field. The `confirmation` field is gone.
  - A surface asks for a receipt with `surfaceProperties.renderReceipt`; `A2uiSurfaceCard` answers with the reserved action `jini.surfaceMounted`. Surface content may not use that name.

  What hosts must change:

  - Branch on `renderStatus` instead of `!rendered`, which is also true for `unconfirmed`.
  - Bind `ChartDrawReportContext.Provider` (`@jini-ai/ui/charts/react`) as `surfaces.interactiveUi.DrawReportProvider` for `@jini-ai/chat`. Without it, a surface with registry components such as charts stays `unconfirmed`, because the card cannot tell a drawn chart from its data table.
  - Deliver the `jini.surfaceMounted` action to the actions route. Never turn it into a chat message.
  - A custom surface renderer stays `unconfirmed` until it sends the receipt (`buildRenderReceiptMessage`).

- Hosts can erase stored personal text with `RoutineStore.erase({ routineIds, runIds })`: run entries, run summaries and errors, and a deleted routine's name, prompt and job. It runs in one transaction and returns counts.

- Include finite reset times in run error events.

- Undo approvals can display Trash labels that need redaction or a fallback name while preserving the exact target binding.

- Keep split stderr masking ordered when appends overlap or a run finishes during a write.

- Preserve buffered stderr when a run event append fails and the operation is retried.

- Keep masking split values when the host updates its secrets between stderr chunks.

- Omit stderr from failure details if it could not be checked when it arrived.

- Run traces: a tool call made through a CLI bridge is counted once, the default session id no longer holds a structured launch ref (which can contain the user message), and a delegated tool failure records one incident, not two.

- Undo previews can identify items that will move to Trash. The approval card lists only names from eligible records and keeps restoration data private.

## 0.7.47

- Keep accepting chat uploads when the attachment folder is removed while the daemon is running. The record folder is created again, private to the user, instead of every upload failing with a 500 until a restart.

- The close-live-chat route also takes `chatIds`, `principalId` or `everyone: true`. Closing another person's chats is refused unless the host supplies `canCloseOthers`. A `principalId` in the body is now read, where it used to be ignored. `@jini-ai/daemon` exports `toLegacyWarmPeerRecord` for hosts that keep the older peer-turn record shape.

- A run you cancelled no longer ends with the turn-cap reason, so it is not offered as one to continue.

- A CLI run that reaches its turn cap before producing any text or tool activity is no longer failed with an empty-output error. It ends like other capped runs, with the `max_tool_turns` reason.

- A run stopped by the inactivity watchdog now also stops the agent CLI and the processes it started.

- The "Invalid command arguments" message now names the first three bad fields and what is wrong with each, then "And N more.". Received values are not included. `commandIssueSummary` is exported from `@jini-ai/core`.

- A live chat no longer restarts its agent process when a message carries an image. Each chat has one attachment folder, granted on every turn, and a turn's images are copied into it. The copies are removed when the turn ends, or when the process stops for the turn that started it. No chat is granted another chat's folder. The shared parent folder is removed by `closeLiveChats({ shutdown: true })`, and folders left by processes that ended without it are swept when the next executor with live chat starts.

- `liveChat: false` on a run says it is not a live chat, so it never counts as a principal. A second principal no longer cuts off turns that are still running: Always on turns off at once, and each process stops after its turn. A `createHost` turn that has a session id but no conversation now uses the host's principal, so it no longer turns Always on off.

- When a chat's live agent process does not start, the message now runs as a one-shot process, with a status line giving the reason, instead of failing. Hosts still on the deprecated warm-chat option keep the old failure.

- The `live_chat_status` event of an awake live chat now carries the `model` and `effort` the CLI process launched with, so a host can show what was used.

- A page action refused because no tab is bound to the run now uses the host's wording from `createLostFrontendBindings().wrap`: the lost-binding message, or `frontend_disconnected (retryable)`. The refusal explanation also survives a copied descriptor. The call is still refused. Hosts using `createFrontendControl` and `wrap` need both packages updated. An empty or non-string bind token now counts as no token, so it reads as a disconnected tab and not as a lost binding.

- A run that only needs consent for CLI tools now fails with `NATIVE_TOOL_APPROVAL_REQUIRED` (it was `NATIVE_TOOL_POLICY_UNSUPPORTED`) and carries the tool keys in `error.details.keys`. The run still does not start.

- A failed OpenCode run now says why (usage limit, empty balance, sign-in) when OpenCode wrote the reason only to its own log.

- Recorded tool results now have credentials masked. The result the model receives and personal data such as email addresses are unchanged.

- Retired runtime ids are listed once, behind `isRetiredAgentId`, which the chat picker and the agent routes share.

- `GET /api/runs` accepts `limit` (1 to 1000) and `order` (`newest` or `oldest`). Requests with neither get the same list as before.

- `runRoutes` takes an optional `requireAuth` hook that is checked before every run route, and passes the caller it returns to `onStarted` as `caller`.

- `lifecycle.start()` takes optional `watchdog` settings: a separate startup limit, a filter for what counts as activity, a pause while the run waits for input, an idle warning that clears on activity, and success for a run that times out after reporting its final usage. Without them the inactivity timeout behaves as before.

- Files dropped inside folders now keep their relative path through upload and claim (`relativePath`), so same-named files stay apart. The upload route refuses absolute paths, `..` segments and control characters.

## 0.7.45

- Report a lost Claude, Codex or OpenCode CLI session as `details.kind: 'resume_failed'` on the run error, the kind ACP agents already use. Agent definitions can classify it with `isLostSessionError`.

- Closing a chat or shutting down no longer fails when another process holds the shared mailbox database. The address is released on the next heartbeat.

- Describing a guidance-only tool catalog entry no longer reports an empty input schema, which read as a command without arguments.

## 0.7.44

- Keep Claude signed in and its saved sessions resumable when personal settings are off. App mode now relies on strict MCP configuration and `--setting-sources project,local` instead of a temporary `CLAUDE_CONFIG_DIR`, and warns when an older CLI lacks that flag. Claude's personal auto memory stays off in this mode.

- Route diagnostics through the shared logger so the log-safety ratchet passes. The `routine-wake-reconcile-failed` log entry now reports the error's class and code instead of its message; the `onError` callback still receives the original error.

- A page action refused because no browser tab is attached, or the attached tab does not offer it, now says so instead of reading as a policy denial.

- Raw routes that answer their own 5xx after the failure was recorded now reach the client unchanged, with one incident record instead of two. New export: `markOwnedRouteAnswer`.

- Restore everyday vocabulary on the tool definitions used at runtime.

- Rename `RoutineHandlerRegistry` to `RoutineHandlerSet`. The old name stays as a deprecated alias.

- A schedule can carry `grants.actions`, the exact tool calls its owner approved up front. A scheduled run makes each listed call once without another confirmation card. A different tool or input, a repeated call, a payment, an access grant, a manual run and an interactive run all still ask. An agent needs the owner's approval to add these actions, or to change the job, prompt or schedule they belong to. Hosts forward the new `RoutineJobContext.actionGate` on the run's `RunRef`, next to `scheduled` and `spendGate`.

- Tool-gap auditing recognises the catalog tools under OpenCode's `jini_` prefix, so they are no longer recorded as gaps.

- Return tool permission refusals as forbidden results across local and delegated execution without recording an incident or offering argument recovery.

- Default CLI launches and live chats to personal CLI settings. Turn off Use personal settings to opt into app-scoped CLI configuration.

## 0.7.28

- Release 0.7.28. No functional change in this package; versions move together.

## 0.7.27

- Local owner chats now keep eligible Claude sessions between turns by default. AssistantHost supplies conversation identity and releases sessions on deletion or shutdown. Durable launch callbacks receive trusted chat identity. Kernel security mode `host` keeps process reuse enabled and locks the OS-account mailbox unless `security.singlePrincipal` is true. Only agents with a live adapter register for peer mail. Multi-principal services must set `liveChats.multiPrincipal: true` to disable reuse and the local mailbox before the first turn.
- `createFrontendControl` exposes `hasAttachedSession({ runId })`: a read-only check of whether a live frontend session is currently bound to that run. A host can use it to advertise frontend tools only to runs that have an attached browser tab, instead of offering capabilities that would fail the moment they were called.

## 0.7.26

- Screenshots in tool results can leave the run's events. Pass `lifecycle.toolResultMedia: { store }` (an `ObjectStore`), and `RunLifecycle.emit` saves each large inline image to the store and logs, streams and returns a small `{type:'image', mimeType, url, byteLength}` reference in its place. The new `GET /api/runs/:runId/media/:mediaId` route serves the saved bytes. Without the option nothing changes. When a run's event log goes over its byte budget it still drops inline images, but keeps these references.

## 0.7.25

- Structured agent stdout reaches the run log as whole lines, not one `stdout` event per 64 KiB pipe read. ACP and pi-rpc stdout are framed the same way. In every `stdout` and `raw` diagnostic copy, images are summarized and long strings are cut at 16 KiB with a "truncated, kept N of M characters" note. A line over agent-runtime's 8 MiB line limit becomes one notice that names its size, and a UTF-8 character split across two pipe reads is decoded whole.
- Codex MCP calls in the run log: result images move from the result text to the `tool_result` event's `media` field, and result text or arguments over 64 KiB are cut with a marker naming the kept and total bytes. A delegated result marker in a Codex result is now passed on, so result correlation replaces the verified echo with a note, as it already did for Claude. The model still receives every byte; only the run log's copies are capped.
- The run log keeps the first 1 MiB of an agent's stderr, one notice, and the last 16 KiB at exit, with the count of bytes left out. The byte journal still keeps every byte.
- `createInMemoryEventLog` takes an opt-in byte budget for ended runs, `maxBytesPerRun` and `maxTotalBytes`. Both are off (`null`) unless the host sets them; `SUGGESTED_MAX_EVENT_LOG_BYTES_PER_RUN` (32 MiB) and `SUGGESTED_MAX_EVENT_LOG_BYTES` (128 MiB) are exported as starting values. A live run is never slimmed. Past the budget, an ended run's oldest entries lose tool-result images first, then long tool and diagnostic text, each leaving a marker; conversation text and ids are kept. Replay returns the slimmed copies with no flag, so a host whose finalizer re-reads a run's events from no cursor must leave the budget off.

## 0.7.24

- Tool families keep every visible member and selector entry. The 64-entry cap in `visibleToolFamily` is gone, so a vendor with hundreds of tools in one family no longer loses the ones past 64.

## 0.7.23

- Routines can run `once` at a set time or on a `cron` schedule. Cron expressions use the daemon's own time-zone-aware parser, with no new dependency.

Daily, weekday and weekly presets now follow the same DST rule as cron. A wall time inside a spring-forward gap fires at the transition instant (02:30 fires at 03:00), and a wall time repeated by fall-back fires once, at its first occurrence. A preset used to fire after the gap at the shifted time, and fire again at the second occurrence of a repeated hour. Presets also no longer skip the day before a 23-hour day.

A routine's new `missedRun` setting decides what happens to slots missed while the host was stopped or asleep. `catch-up-one`, the default, runs one late run for all of them. `skip` runs nothing and records one `skipped` run with `missedCount`, `slotAt` (the first missed slot) and `lastSlotAt`; a missed `once` routine is turned off. The routine HTTP routes accept `missedRun` and refuse any other value.

SQLite migration 0003 (`0003_jini_routine_jobs`, pinned) adds the routine job, missed-run, limits, delivery, grants, spend, anchor and tenant columns, the run count, sequence and cost columns, and the `jini_routine_run_entries` and `jini_routine_spends` tables. Existing routines read back unchanged.

Pass `store` to every `RoutineService` that runs `once` routines, so a finished once routine is turned off: `new RoutineService({ persistence, store })`. Without it the routine stays enabled with no next run, and the service logs `ROUTINES_ONCE_WITHOUT_STORE` once.

In `@jini-ai/core`, `RoutineRow` gains optional `missedRun` and `tenant`, and `RoutineRunSummary` gains the `skipped` status with optional `missedCount` and `lastSlotAt`. All the additions are optional, so existing consumers keep compiling. `@jini-ai/admin` labels once and cron schedules and shows skipped runs as "Skipped".

## 0.7.20

- Add "Always on" chat sessions for every agent through the `liveChats` executor option. Overlapping messages now queue, errors use `LIVE_CHAT_*` codes and peer mail survives a failed turn. `warmClaude` stays as a deprecated alias with its 0.7.19 behaviour.
- Forward the reasoning default (`defaultReasoning`) in agent projections.

## 0.7.17

- Passes the detected Codex CLI version into run argument building, so the version-matched skill overrides apply on create and resume.

## 0.7.16

- Extracts admitted tool-input preparation and carries the approval card contract through tool execution.
- AI traces carry the host request trace as correlation.

## 0.7.15

- Stages the isolated config dir early only for `local-full` runs.
- Surface-exchange idle and max lifetimes now derive from `APPROVAL_WAIT_TIMEOUT_MS`, so they outlast the 30-minute approval wait.

## 0.7.14

- Adds filesystemAccess to RuntimeBuildOptions / AgentExecutorRunInput.

## 0.7.13

- Refuse to spawn an agent when personal MCP is off and its final launch arguments do not isolate MCP. Never read personal MCP servers when they are off.

## 0.7.19

- Keep opted-in Claude chats available for replies with idle tools denied. Route cancellation to the intended run.

- **Behavior change.** Completed `ToolExecutionResult.output` contains the handler payload, with input repair notes only in `normalizationNotes`. BYOK and delegated MCP content still show the notes to the model.

- Show the closed empty input schema for schema-less tools on the catalog detail route.

- Support host operation dispatch and exact approval surfaces behind the existing delegated tool authorization and confirmation gates.

## 0.7.7

### Changes

- Stage allowed user-scope MCP servers in a private Claude `--mcp-config` and support app-owned Codex session staging.

## 0.7.6

### Changes

- Isolate run, tool, and scheduler failures and move SQL implementations behind repository ports.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, the extraction from the CMS host into Jini and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add plugin preflight routes, prompt fitting, assistant host bindings, and reporter-based tool failures.
- Use redacted logs, widen read-only tool discovery past unregistered hits, and avoid duplicate bridge tool-gap reports.

## 0.7.2

### Patch Changes

- @jini-ai/agent-runtime@0.7.2
- @jini-ai/core@0.7.2
- @jini-ai/db@0.7.2
- @jini-ai/http-kit@0.7.2
- @jini-ai/platform@0.7.2
- @jini-ai/protocol@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1
  - @jini-ai/db@0.7.1
  - @jini-ai/http-kit@0.7.1
  - @jini-ai/agent-runtime@0.7.1
  - @jini-ai/platform@0.7.1
  - @jini-ai/protocol@0.7.1

## 0.7.0

### Patch Changes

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
  - @jini-ai/agent-runtime@0.7.0
  - @jini-ai/http-kit@0.7.0
  - @jini-ai/protocol@0.7.0

## 0.6.23

- Security hardening.

## 0.6.22

- Child stdout can be framed and sanitized line by line before parsing. A timed-out or cancelled delegated tool can report host-loaded recovery facts through `recoverInterruptedTool`, with no retry.

## 0.6.19

- `DelegatedToolsHttpDeps.toolRegistry` takes a list-only registry view (`Pick<ToolRegistry, 'list'>`): the route only reads descriptors, and hosts pass descriptor-only facades.
- Redact exception logs with the shared core redactor while preserving correlation IDs and error codes.
- Redact host-supplied paths and payload names in the default migration logger; preserve bind-error callback object assertions.

## 0.6.17

### Patch Changes

- Handle npm 12 pack JSON through the shared parser in packed agent-session fixtures.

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

- aef0152: Folder-limited Claude runs get a private per-run CLAUDE_CODE_TMPDIR (a 0700 /tmp/jini-\* directory, removed on exit, crash, cancellation or startup failure). The sandbox grants only that run's scratch subtree; the shared per-user /tmp/claude-<uid> grant is gone, and overlong bases are refused instead of falling back to shared scratch.
- e9f64d4: PROTOTYPE (cloud/observability-1025, not for release): `withToolCallObservability` (`@jini-ai/daemon/tool-recovery`) makes each tool call one `tool.call` operation on a structural observability slice; execution errors are reported, validation errors are counted only.
- a0ce70f: Add opt-in host-managed SQLite event-log schema setup, a borrowed-kernel factory that joins host transactions (its replay reads one statement snapshot, so it also works on read-only kernels and inside a host run()), and append receipts for conflicting retries or retention-cap refusals. Existing append defaults and FIFO retention remain unchanged.
- 0728914: Engine guard clean-up (`pnpm guard` 106 -> 0): layer, subpath-isolation and module-state findings fixed by moving
  shared contracts to their owners instead of reaching across domains. Additive public API: `@jini-ai/core/filesystem`
  (guarded-reader contracts), `useFetchQueryScope` from `@jini-ai/ui` fetch-query (per-provider query scope),
  `@jini-ai/chat/react` re-exports of the accepted-input, run-state and agent-plugin chat-state helpers. The Claude
  filesystem probe cache in `@jini-ai/agent-runtime` is instance-owned. No behaviour change intended; host-facing
  breaks are listed in `owner-store-to-server` and `guard-host-ports`.
- cbce255: Apply AI-trace capture policy to errors, contain tracing and sink failures, preserve canonical
  usage and stop reasons, accumulate request usage snapshots, scope tool identities per request,
  and finalize traces from committed terminal events including inactivity watchdog completion.
  Provider/session trace mappers now receive object arguments.
  A trace whose stream subscription is refused or rejects after `run_started` is now finished from
  the run's real terminal state (`waitForTerminal`, in the background) instead of being dropped.
  `RunLifecycle.waitForTerminal` takes an optional `{ signal }`: aborting it rejects with the reason and
  unregisters the waiter. The traced lifecycle gains `dispose()`, which releases open traces without
  finishing them and cancels those background waits; the server kernel's `close()` calls it after the
  agent runtime stops, so a retained kernel keeps no recorder or waiter.
- 803a949: Observability vendor adapters as provider subpaths: `@jini-ai/diagnostics/observability/opentelemetry` (moved from the first host's core) and `@jini-ai/diagnostics/observability/sentry`, each returning `{ port, dispose }` with optional peer SDKs. Review fixes: attribute strings and `Error.name` redacted and capped; fan-out isolates each adapter's tracker creation and end; Sentry root operations start fresh traces and never call `NodeClient#init()` or channel injection. `withToolCallObservability` exports a fixed label for unregistered tool ids and adds `user.id` (pseudonymous principal).
- b1fcb8f: AI tracing no longer reopens a trace when `dispose()` runs while the underlying start is pending; `waitForTerminal()` observes its abort signal while a durable start append is still pending; the fenced-outbox conformance overlap case reports a synchronously throwing `awaitOverlap` hook as a barrier failure (contender settled, nothing unhandled) and `awaitOverlap` is documented.
- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [cbce255]
- Updated dependencies [6ecbdb2]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13
  - @jini-ai/protocol@0.6.13

## 0.6.12

### Patch Changes

- @jini-ai/core@0.6.12
- @jini-ai/protocol@0.6.12

## 0.6.11

### Patch Changes

- Mid-run message relay for MCP-bridged engines (Codex, ACP, Antigravity): `registerMessageRelayRoutes` on `@jini-ai/daemon/http`; mid-run messages queue instead of interrupting, and recovery waits on an uncertain probe.
- Site agents are confined to the site folder: Claude file tools are bounded to the site root and private temp dir, and attachments are staged inside the site (`stageAttachmentClaim`).
- Tool inputs apply a sole near-miss and declared input aliases; plugin-load outcomes are reported; `web_fetch` reads SVG/JS as text; `content_read` suggests its resource first; the browser falls back to system Chrome.
- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11
  - @jini-ai/protocol@0.6.11

## 0.6.10

### Patch Changes

- 4f52784: Stop advertising agents `AgentExecutor` cannot run.

  The built-in `agents` feature scanned every runtime definition, but `AgentExecutor` rejects some of
  them (`antigravity`, whose deferral is documented in that module). A consumer could therefore offer a
  user an agent that failed the instant it was selected, with the mismatch visible nowhere.

  - `@jini-ai/daemon` exports `isAgentExecutorSupported(def)` and `assessAgentExecutorCompatibility(def)`.
    `run()` now consumes the latter instead of re-checking the conditions itself, so the discovery-time
    answer and the run-time guards cannot drift apart. Error messages are unchanged.
  - `@jini-ai/server`'s `agents` feature applies the predicate by default, and exports
    `isExecutableDetectedAgent` for hosts that want it directly.

  `antigravity`'s definition remains in `@jini-ai/agent-runtime` — the predicate is advisory, and a
  non-`AgentExecutor` launch path can ignore it. An id with no registered def is kept rather than
  dropped, so a host supplying its own `detector` is unaffected.

  Note for anyone implementing something similar: the predicate deliberately takes the full
  `RuntimeAgentDef`, not a projected `DetectedAgent`. That projection omits `maxPromptArgBytes`, and the
  argv-bound defs (`aider`, `deepseek`) qualify solely through it — judging the projection would have
  dropped two working agents while fixing one broken one.

- 8ff5653: Drive Antigravity (`agy`) — the 24th and last agent definition `AgentExecutor` rejected.

  `AgentExecutor` drove 23 of 24 registered definitions. Antigravity was rejected by an explicit
  `def.id === 'antigravity'` guard, for two reasons that are real but narrow:

  - **`agy` can print an OAuth sign-in URL to stdout and still exit 0.** Streaming stdout live shows
    that URL to the user as if it were the model's reply — a URL that carries the daemon operator's
    `client_id`/`redirect_uri` into a chat transcript, and that is useless to click anyway (`agy -p`
    print mode has no field to paste the resulting auth code into).
  - **`agy` has no `--model` flag.** The model choice is written into one process-global
    `~/.gemini/antigravity-cli/settings.json` that `agy` reads on its own startup, so two concurrent
    runs race: run A writes model A, A spawns, B writes model B, and only _then_ does A's `agy` read
    the file — so A silently executes on B's model.

  Both are now met by **declarative `RuntimeAgentDef` fields the executor reads generically**, joining
  the 14 optional behavior flags (`promptViaFile`, `authProbe`, …) that already work this way. There is
  no agent-id branch anywhere in the dispatch path — a deliberate divergence from Open Design's own
  daemon, which hardcodes the id twice.

  New on `@jini-ai/agent-runtime`'s `RuntimeAgentDef`:

  - `needsAgentLogFile?: boolean` — asks the caller to stage a temp path and pass it as
    `RuntimeContext.agentLogFilePath` before `buildArgs` runs, mirroring `promptViaFile`. Staged by the
    new `prepareAgentLogFile(def, label)` (the sibling of `preparePromptFileForAgent`; it creates only
    the `0o700` containing directory, since the log file is output the CLI authors, not input we do).
  - `stdoutPolicy?: RuntimeStdoutPolicy` — `{buffering: 'live'}` (the default, and every other
    definition's behavior) or `{buffering: 'until-close', sanitize?}`. A discriminated union rather
    than two flat fields on purpose: a sanitizer is only meaningful on the buffered path, because the
    pattern to redact can straddle two `'data'` chunks. Two independent flags would let a definition
    declare a sanitizer the caller could not honor — a confidentiality gap that _looks_ closed.
  - `runtimeLock?: RuntimeLock` — a mutex around a process-global side effect `buildArgs` performs.
    Acquired before `buildArgs`, released on whichever of `waitForHandoff` settling or process exit
    comes first. Releasing on exit is load-bearing, not a fallback: a watcher that stops polling means
    "I stopped watching", never "the child definitely didn't read the file".

  All three are stripped from the `DetectedAgent` registry projection. They instruct whoever _spawns_
  the CLI, not whoever lists agents — and two carry closures, which `JSON.stringify` would flatten into
  a misleading `{"buffering":"until-close"}` / `{}` rather than omit.

  In `@jini-ai/daemon`, `AgentExecutor` now stages a log file when `needsAgentLogFile` is set (released
  on every pre-spawn, spawn-failure, and close path alongside the prompt file, through one composed
  `cleanupStagedFiles` closure), calls `runtimeLock.acquire()` before `buildArgs`, and branches its
  `streamFormat: 'plain'` stdout handling on `stdoutPolicy`. `assessAgentExecutorCompatibility` no
  longer rejects anything by id, and `isAgentExecutorSupported` now accepts all 24 definitions.

  **No behavior change for any other agent.** Antigravity is the only definition declaring any of the
  three fields; the other four `streamFormat: 'plain'` definitions (`grok-build`, `aider`, `deepseek`,
  `qwen`) keep streaming live, per chunk, which `aider`'s and `deepseek`'s own comments call out as
  deliberate. That is pinned by an explicit regression test rather than left implied.

  One thing worth knowing if you consume the run event stream: on the buffered path the raw `'stdout'`
  echo is held back and sanitized too, not just the `'agent'`/`text_delta` copy. Emitting an
  unsanitized raw echo while withholding the chat copy would leak the exact string the sanitizer exists
  to remove to any subscriber. The opt-in byte journal still records raw bytes per chunk — that is its
  documented contract, and it deliberately lives in a separate `EventLog` instance that is never
  replayed to run-event subscribers.

- 3fe4d14: Store tool-result images once in media, preserve model-facing pixels, and provide opt-in digest-verified echo summaries and bounded image-safe diagnostics. Hosts with exact-byte journaling must inject a separate stdout blob/reference writer.

  Preserve conflicting image representations during digest verification, and keep the required bridge executor authoritative when route dependencies supply optional settings.

- e16a907: Choose reported-cost semantics from agent definition metadata rather than a vendor id; absent metadata retains per-run behavior.
- 4f52784: Add `createRunScopedContextStore` and widen `ResolvedRunInput` with the executor's optional inputs.

  **`createRunScopedContextStore<T>({ lifecycle })`** — bind/resolve/auto-evict keyed by run id, for
  host-owned context that must survive the gap between starting a run and a later delegated call that
  carries only that run's id. `resolve` fails closed (`RunContextNotBoundError`) rather than fabricating a
  default, and bindings are evicted when the run reaches a terminal state.

  `resolveRunInput` could already decode and stash such context, but it is handed no lifecycle and so
  cannot register the eviction half — leaving a map that only grows and keeps stale authority resolvable.
  Owning both halves together is the point. `T` is fully generic: this helper does not decode
  `contextRef`, does not sign or verify anything, and has no notion of a principal. It is in-memory only,
  and says so — after a restart every `resolve` fails, which is the correct posture rather than a gap.

  **`ResolvedRunInput` now carries `permissionMode`, `model`, `reasoning`, and `credentialEnv`**, each
  forwarded to `AgentExecutor.run()` only when present.

  `permissionMode` is the load-bearing one and closes a real trap: every def with an auto-approve flag
  (`bypassPermissions` / `--yolo` / `--dangerously-skip-permissions`) applies it by default when the field
  is absent. A host that had been passing `'restricted'` to `AgentExecutor.run()` by hand and then adopted
  `createDefaultRunStartHandler` would silently have started auto-approving every action — a security
  regression wearing the clothes of a refactor. Existing behavior is unchanged: omitted fields are omitted
  from the executor call, never passed as an explicit `undefined`.

- 4f52784: Add a `sidecar-strict` security mode and per-run MCP credential propagation.

  For a daemon whose threat model is **another process running as the same OS user** rather than a
  remote attacker, the existing `jini-local` mode is a no-op: `registerApiBearerAuthMiddleware`
  short-circuits for any loopback peer before it reads the `Authorization` header, and a `127.0.0.1`
  bind keeps remote hosts out while doing nothing about a co-resident process. A consumer that spawns a
  Jini daemon holding real authority — starting agent runs, executing tools against a real database —
  previously had to write its own middleware.

  - `@jini-ai/http-kit` gains `requireStrictBearerToken`: fail-closed 503 when the named token env var
    is unset, 401 on mismatch, **no loopback exemption and no disable flag**. Its `tokenEnvVar` is
    required with no default, so this package never names a host's secret.
  - `composeJiniKernel` gains `security: { mode: 'sidecar-strict', host, tokenEnvVar, exemptPaths? }`.
    Purely additive — `host` and `jini-local` are unchanged by construction, since the modes are arms of
    a discriminated union. The strict gate mounts ahead of the JSON body parser, so a caller it rejects
    never has its body parsed.
  - `@jini-ai/daemon`'s `McpJsonInjectionOptions` gains `credential?: (runId) => string | Promise<string>`
    — a **resolver, not a string**, because injection options are built once before any run exists and a
    boot-wide shared secret would defeat the point of scoping a credential to a run. It is delivered to
    the child as `JINI_DAEMON_TOKEN`.
  - `@jini-ai/mcp`'s `jini-mcp` reads that variable and attaches `Authorization` to every daemon call.
    Optional throughout: with no credential, request headers and `.mcp.json` output are byte-identical
    to before.

  Also generalized: both existing bearer gates now compare tokens in constant time (`timingSafeEqual`)
  and share one header-parsing helper, closing a timing side channel and removing a duplicated regex.

- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [3fe4d14]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10
  - @jini-ai/protocol@0.6.10

## 0.6.9 — 2026-10-22

- 2026-10-22: Memory fixes (bounded event log and tool-executor audit), chromeIntegration option, provider-plugin registration, coverage.

## 0.6.8 — 2026-10-16

- An unknown tool on the read-only gateway points to discovery, never a mutation 409 (75d37c32).

## 0.6.7 — 2026-10-15

- An unknown tool id is a `400 BAD_REQUEST`, not a redacted `500 INTERNAL_ERROR` (b4a3abad): `ToolExecutor` throws `ToolInputError` naming up to eight registered ids the unknown id prefixes (e.g. `content_read` → `content_read.menu`), and the delegated-tools route returns that message.

## 0.6.6 — 2026-10-14

- A failed jini MCP bridge now says why (8bc0f07d): the run still stops at once, but a disposable credential-free copy of the bridge is spawned, sent MCP `initialize`, and its exit code + stderr tail (e.g. `ERR_MODULE_NOT_FOUND`) go into the `MCP_BRIDGE_UNAVAILABLE` message and `error.details`, emitted before the run's end event. `probeMcpBridge` is exported so hosts can run the same check at boot; `mcpJsonInjection.probeOnFailure: false` opts out. The baseline agent env moves to `agent-env.ts` so probe and launch share one allowlist.

## 0.6.5 — 2026-10-14

- Express 5 accepted: the optional `express` peer is now `^4.21.0 || ^5.0.0` (1442d875), so an Express 5 host no longer hits ERESOLVE.

## 0.6.4 — 2026-10-13

- ACP runs forward the run's `permissionMode` to `attachAcpSession`, so a `bypass` run allows each ACP tool request once and a restricted run rejects it, instead of failing on the first permission request. Peer `@jini-ai/agent-runtime` floor is now `^0.4.10`.

## 0.6.3 — 2026-10-13

- `createAgentExecutor` accepts `codexDisablePlugins` and `piGracefulShutdownMs`; absent, they resolve once from `hostEnv` (`CODEX_DISABLE_PLUGINS`, `PI_GRACEFUL_SHUTDOWN_MS`). Peer `@jini-ai/agent-runtime` floor is now `^0.4.7`.

## 0.6.2 — 2026-10-13

- Agent executor and host tools import `@jini-ai/platform/command` and `/process` instead of the platform root; peer `@jini-ai/platform` floor is now `^0.5.5`. No behavior change.

## 0.5.4 — pending release

- Re-export the canonical core surface-exchange contracts and parameter constants. Store and ask/report behavior are unchanged; requires core 0.4.2.

## 0.5.3 — 2026-10-06

- Message attachments reach every runtime: new `prepareMessageAttachments` / `messageContentWithImages` (+ `MessageAttachmentImage`, `MessageAttachmentSource`, `MessageAttachmentReader`) turn claimed refs into image pixels for providers and a file notice for non-images.
- `AttachmentStore.listPendingForOwner({ ownerId }, { runId })`: with the claiming `runId`, that run's own claimed attachments stay discoverable (owner match still required); without it, behavior is unchanged.
- The agent executor reports the CLI session id on an early `status` event so hosts can checkpoint a run before it ends; run lifecycle carries it through.
- Requires `@jini-ai/protocol` ^0.4.1 and `@jini-ai/agent-runtime` ^0.4.1.

## 0.5.2 — 2026-10-06

- No slow-run notice while a delegated tool waits on a surface: the first `emitSurface` of a call suspends the notice and the call's end resumes it. Suspensions are counted, so with two calls in flight the first to finish does not re-arm the notice over the other's open form; `resume()` drops suspensions left by an ended run.

## 0.5.1 — 2026-10-05

- The `@jini-ai/db` peer range is `^0.2.0 || ^0.3.0` (daemon uses only db's kernel and store entries, which 0.3.0 leaves unchanged), so a host on db 0.3.0 installs without a peer conflict.
- Internal `@jini-ai/*` runtime dependencies are caret ranges (`workspace:^`) instead of exact pins.

## Unreleased (shipped in 0.5.0)

### Fixes

- Keep packed session-store test fixtures within daemon's source root, use the SQLite driver's zero-argument close API, and declare PostgreSQL test types with `@types/pg`.

- Align parser feeds, event sinks, run streams, attachment matchers and OAuth cache construction with current dependency APIs.
- Omit absent optional arguments under strict TypeScript checking; restore lifecycle event input, terminal options and the delegated `tool_result` discriminant.
- Compile tests alongside source and update test fixtures to current callback and argument contracts without removing assertions.

## 0.5.0 — 2026-10-02

### BREAKING

- Daemon HTTP route packs and read-only tools now belong to this package. Run services use concept subpaths, optional HTTP peers and canonical core contracts.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

### BREAKING — HTTP and run coordination ownership

- Add optional `./http` with route packs moved from HTTP kit, plus `./read-only-tools`.
- Remove delegated policy facades; use real policy exports with host messages and core IDs.
- Run coordination modules use concept paths. Surface exchanges take core Clock/IdGenerator;
  the Node credential adapter uses core token comparison. Database-lane object APIs reconciled.
- HTTP kit and Express are optional HTTP peers; chat is test-only.

- BREAKING: All three session-store factories and SQLite event logs accept optional core `Clock` through `{ clock }` instead of `{ now }`, preserving system-time defaults.

## 0.4.0 (unpublished release candidate)

- Session-id adapters and the SQLite event log move to dedicated store subpaths; all database connections are injected.

# @jini-ai/daemon

## 0.2.1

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
  - @jini-ai/protocol@0.1.2
  - @jini-ai/core@0.1.2
  - @jini-ai/agent-runtime@0.2.1
  - @jini-ai/platform@0.1.2

## 0.2.0

### Minor Changes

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

- 0d15314: Add a neutral Composer footer slot for host-owned controls, forward an optional host-selected model through every AgentExecutor runtime transport, expose daemon-owned live agent/model discovery with an explicit rescan route, and recognize Claude Code's partial-stream `message_delta` turn boundary so successful stream-json runs close cleanly.

### Patch Changes

- e181b22: Enforce flat-package domain/runtime/admission metadata, invert optional capability dependencies,
  inject failure-contained run-stream encoders, clean up provisional replay subscribers, and add a
  neutral node-host HTTP-extension composition seam.
- Updated dependencies
- Updated dependencies [0d15314]
  - @jini-ai/protocol@0.1.1
  - @jini-ai/core@0.1.1
  - @jini-ai/platform@0.1.1
  - @jini-ai/agent-runtime@0.2.0

## Unreleased — C2 concern ownership

- Add audit, held surface-exchange, session-coordination, live-run credential and ownership subpaths; convert daemon calls to required/optional object arguments and inject host ports.
- Make watchdog cancellation permanent and agent permission defaults restricted, with explicit bypass and invalid-mode rejection.

- Added isolated SQLite event-log and rich legacy session entries with host injection.
- Added neutral session-id port, in-memory store and shared-kernel SQLite/PGlite/Postgres adapters.
- Preserved durable cursor validation, default cap 2000, dedupe/restart/media semantics.
