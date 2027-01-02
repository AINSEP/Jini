## 0.7.71

- `AgentHarnessResult.limit` can be `maxOutputTokens`, set with `reason: 'done'` when the model's last reply was cut off by its own output limit.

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

- Moved from 0.7.70 to 0.7.71 because they share the release version: @jini-ai/admin, @jini-ai/agent-door, @jini-ai/agent-harness, @jini-ai/agent-plugins, @jini-ai/agent-runtime, @jini-ai/agentic, @jini-ai/analytics, @jini-ai/artifacts, @jini-ai/canvas, @jini-ai/capability-providers, @jini-ai/chat, @jini-ai/cli, @jini-ai/cms, @jini-ai/commerce, @jini-ai/computer-use, @jini-ai/connectors, @jini-ai/cookie-consent, @jini-ai/core, @jini-ai/daemon, @jini-ai/db, @jini-ai/desktop-host, @jini-ai/devops, @jini-ai/diagnostics, @jini-ai/file-processor, @jini-ai/http-kit, @jini-ai/infra, @jini-ai/integrations, @jini-ai/mcp, @jini-ai/memory, @jini-ai/node-adapters, @jini-ai/oauth, @jini-ai/observability, @jini-ai/office, @jini-ai/platform, @jini-ai/plugin-catalog, @jini-ai/plugins, @jini-ai/protocol, @jini-ai/provider-plugins, @jini-ai/registry, @jini-ai/sandbox, @jini-ai/search, @jini-ai/server, @jini-ai/sidecar, @jini-ai/theming, @jini-ai/ui, @jini-ai/ui-kit, @jini-ai/user-management, @jini-ai/vibecoding, @jini-ai/voice.
  Stayed on an independent version because they were outside the 0.7.70 release group: @jini-ai/cms-forms@0.7.12, @jini-ai/rn-app-modules@0.1.1.

## 0.7.70

- Continue and Retry keep working after a rerender of the same conversation. A failed Connect clears once a key is saved another way, and a key the provider refuses with 401 is said in plain words: the probe routes now answer `providerStatus`. A host with no API chat mode can set `byokRuntime.keySaved` so the API row reads "Key saved". The gap trailer may carry a note: `JINI GAP: <text>`.

- Expose structured types, codes and source frames for browser errors and their causes without including message text in those facts.

- Keep the existing cards-only matching.

- Record the native completion event and masked, shortened error text for each failed child thread in the existing tool trace. Trace destinations keep their configured error text policy.

- Share control action classification while preserving browser and desktop approval decisions.

- Add updated and dropped import outcomes and a retryable finishImport call to free a staging slot after a copy update or discard.

- Add an optional Email tab for form notification rules, validate and preserve routing, and deliver answers to matching recipients. Enable hosts to create, find and separate reusable HTML blocks through the widgets library and page editors.

- Record helper exits with start and stop information. Apps can pass an observability port to runProgram or use startProcessTrace with an existing launcher. MCP sessions can read a fresh traceparent for each request. Trace reads and span exports include result and reasonCode while retaining existing outcome fields. AI traces identify recovered and terminal failures.

- Let Claude choose its own effort when the launch specifies neither a model nor an effort.

- Share error locations and live wire types without requiring the full session and launch modules.

- Keep masked tool diagnostics and matching HTTP references, mark rejected calls as failed and signal store close failures. Bound interrupted reply recovery, show draft slugs as text and guard term and newsletter edits against stale versions.

- Share a run's trace read across panels and include failed tools outside a truncated SQLite timeline.

- Preserve underlying read, parsing and validation failures without changing public messages. Reserve room for cause codes and locations when recording long stacks.

- Prefer live Bedrock and media provider model lists supplied by host clients. Identify offline choices explicitly and respect successful empty lists.

- Local SQLite traces now keep metadata by default, including in development. To keep masked prompt, response and tool text, pass `capture: 'full'` to openAppTrace, openDefaultLocalTrace or the direct store, or set capture to full in the SQLite provider settings for each sink. Existing rows are unchanged. Error text still defaults to redacted independently.

- Filter timing and observability reads by architecture and literal computer model prefix. Hosts can supply both filters to the observability page. Include launch details on crashes. Support strict oldest-first retention and recording every database query as opt-in settings. Carry trace parents over worker and child messages, including isolated SQLite reads. Explain comparison failures in plain language. Keep a separate local failure record in the default SQLite server preset and in installed Electron apps with full tracing off.

- Allow hosts to mark a request as failed while preserving its HTTP response code through browser and server tracking.

- Opening an AI run now lists its failed tool calls with the tool name, the recorded input and the error message, and a table row no longer offers to open when there would be nothing to show. A trace read gives a failed call's input as it was recorded and masked; custom tables can show the same detail through the optional `rowDetail` property.

- A host can start OpenCode in a private config home with full access: `permissionMode: 'bypass'` with `openCodeIsolatedProviders`. A tool that is on runs, one switched off or named in `disallowedTools` is denied, and deletes still wait for the approval card.

- Share process measurements and fallback reporting without loading host adapters or changing the process entry point.

- Register the read-only product usage tool when the host supplies the reader.

- Make key cards shorter and easier to use: the "Get a key" address is a real link to the page that makes the key, repeated CLI and provider rows are gone, and an empty status line no longer leaves a gap under the buttons. Card details accept `format: 'link'`, and provider keys accept `helpKind: 'docs'` when only documentation is known.

- Surface a quiet OpenCode stream error before the inactivity timeout.

- Keep reported currency and token totals through chat replay, reconcile session snapshots by unit, and count repeated result IDs once.

- Keep useful matches for sparse searches while filtering generic actions shared by a majority of tools.

- Apply the CMS `posts-published-at.sql` migration before saving editorial publication dates on posts and imports. Existing posts can still be listed and saved before migration. Future dates use scheduled publishing.

- Keep request-specific incident storage in Node hosts and share accepted receipts across HTTP and telemetry callbacks.

- A definition can set `keepsSavedModel` to keep a saved model id while offering no free-text entry. It is reported by detection, the inventory and the daemon's agent list, and replaces a check on one agent's id. `validateRuntimeSelection` takes an optional `savedModelId`. With a live list, a newly chosen id that is not on it is refused and the saved one stays valid; the CMS selection write passes it.

- The shared secret shape covers more `sk-` key types. A new root key file and its folder are flushed to disk. The history secret scan considers every path a file's contents had. OpenCode's personal tool approval applies alongside the person's existing permission rules. An MCP server passed to the agent harness can be marked `hostGated` when the host asks about its tools itself.

- Share incoming event recording and retry helpers through the core Node entry. Preserve the integrations webhook API and keep commerce independent of its adapters.

- Apply shared redaction to the API key form's status text and to provider tool loop run events.

- Allow hosts to limit OpenCode subagent tools while keeping the main session and the default tool set unchanged.

- Allow separate trace table ages and byte budgets with a fixed pruning order under overall storage pressure.

- Filter unsupported common-word matches consistently across BM25F and SQLite FTS5.

- Remove weak one-word results behind complete two-word tool matches.

- Report fallback decisions through the error port and expose recorder connections, loss categories and the most recent successful write in readLosses. A burst of identical queued errors can share an occurrence count to leave room for distinct failures. For an isolated test server, verifyObservability from @jini-ai/core/errors/testing checks the saved evidence and recorder isolation.

- Retain verified user attribution in post and taxonomy revision history.

- Allow a host or conversion caller to select an available H.264 encoder.

- Moved from 0.7.69 to 0.7.70 because they share the release version: @jini-ai/admin, @jini-ai/agent-door, @jini-ai/agent-harness, @jini-ai/agent-plugins, @jini-ai/agent-runtime, @jini-ai/agentic, @jini-ai/analytics, @jini-ai/artifacts, @jini-ai/canvas, @jini-ai/capability-providers, @jini-ai/chat, @jini-ai/cli, @jini-ai/cms, @jini-ai/commerce, @jini-ai/computer-use, @jini-ai/connectors, @jini-ai/cookie-consent, @jini-ai/core, @jini-ai/daemon, @jini-ai/db, @jini-ai/desktop-host, @jini-ai/devops, @jini-ai/diagnostics, @jini-ai/file-processor, @jini-ai/http-kit, @jini-ai/infra, @jini-ai/integrations, @jini-ai/mcp, @jini-ai/memory, @jini-ai/node-adapters, @jini-ai/oauth, @jini-ai/observability, @jini-ai/office, @jini-ai/opencode, @jini-ai/platform, @jini-ai/plugin-catalog, @jini-ai/plugins, @jini-ai/protocol, @jini-ai/provider-plugins, @jini-ai/registry, @jini-ai/sandbox, @jini-ai/search, @jini-ai/server, @jini-ai/sidecar, @jini-ai/theming, @jini-ai/ui, @jini-ai/ui-kit, @jini-ai/user-management, @jini-ai/vibecoding, @jini-ai/voice.
  Stayed on an independent version because they were outside the 0.7.69 release group: @jini-ai/cms-forms@0.7.12, @jini-ai/rn-app-modules@0.1.1.

## 0.7.68

- A person can save a key for any provider OpenCode supports (the models.dev catalog, shipped as a snapshot), including providers that need several values. New `@jini-ai/core/provider-keys` for provider pickers, `opencodeProviderKeyTables` in `@jini-ai/agent-runtime/provider-env` for a fresher catalog, and a `providerKeys` option on the native runtime.

- Tool schemas sent to a model provider now always have a plain object root, so a tool with `oneOf`, `anyOf`, `allOf`, `enum`, `const` or `not` at the top level no longer fails the whole request. New `@jini-ai/core/provider-tool-schema`.

- `approvalToolHandler` takes two opt-in options, also as `HumanConfirmSpec` fields. `timed` gives a run-bound card the normal idle and maximum lifetimes, keeping its run lease, receipts, abort and revoke. `keepHostCopy` keeps the host's card title and description when the assistant supplies its own, on single and batched cards. Both are off by default.

## 0.7.66

- Agent harness turns can keep one engine session per chat, carry images and text files, take step and cost limits, send the agent's questions to the host, ask before tools delete, pay, or send or post to other people, take the host's system prompt, and set a reasoning effort. Stopping a turn or disposing the agent also ends an OpenCode server that is still starting, and `env` sets that process's environment. `listModels` and `getModelInfo` describe models before an agent exists. The BYOK turn accepts the new fields. `AskChoiceQuestion` now lives in `@jini-ai/core` and is still exported by `@jini-ai/mcp`. `@jini-ai/agent-runtime/harness-hooks` also exports `listProviderModels`.

- Member delete, disable and enable, export revoke, and newsletter subscription create and import no longer wait for a prompt nobody can answer. They now set `confirmationNeedsDelegate` beside `requiresConfirmation`: an executor with an `ExecutionDelegate` asks as before; one without runs the call, and `applyApprovalPolicy` shows the one card for a class the host asks for (and takes over the delegate's question, so there are never two).

- Approval cards follow one rule by name: deletes, payments, and anything sent or posted to other people.

  - No card for comment moderation, message labels and read marks, saving drafts, publishing the site's
    own content by tool name, or turning a renewal off.
  - Approving, unapproving, rejecting, resolving or moderating an email, message or DM still asks: it can
    release or answer a held message.
  - A browser button labelled "Publish page" or similar still asks, because the button can be on any site.
  - A host can pass `isKnownFreeCall` to drop the spend card for one call it has verified buys nothing.
  - `classifyToolCallApproval` accepts `knownFree` and `connectedTool`.

- A browser's own `fetch` now works everywhere a port holds it. It was called as a method of the object that stored it, which browsers reject with `Illegal invocation`: a tab stream opened with headers never attached, and a host passing `window.fetch` to the chat transport, the BYOK turn, the A2UI action poster, the attachment validator or the embed widget's stream transport saw every request fail. `@jini-ai/core/contracts/runtime/testing` adds `browserLikeFetch`, a test `fetch` with that rule.

- Agent definitions can declare `providerKeys`; OpenCode declares Google Gemini. A forwarded `GEMINI_API_KEY` is also passed to the OpenCode child as `GOOGLE_GENERATIVE_AI_API_KEY`, which it reads.

- Add `dns_replace_nameservers` and the `DnsRegistrar` port (`planNameserverChange`, `applyNameserverChange`). A host supplies `registrarFor` (its registrar adapter and saved credentials) and `approvalToolHandler`; with no adapter the tool returns manual steps. No registrar adapter ships with this release.

- A bare `cancel` argument value, or one that only removes or revokes a permission or access, no longer asks a delete card. Tool names and generic executor actions are unchanged.

- Skills installed from GitHub can be checked for updates and updated. `checkSkillUpdate` reports the folder's newest commit, the changes file by file with a text diff, and whether the installed copy was edited; `applySkillUpdate` replaces the copy only with the checked commit and puts it back if anything fails. `SkillFilesystemPort` gains an optional `readdir`, which updating needs.

- Adds the `skills_check_update` and `skills_update` assistant tools and the `GET`/`POST` `skills/:toolId/update` admin routes.

## 0.7.65

- Replacing an Agent Plugin with one from another publisher now shows who it changed from and to, at upload preview, install, update and activation. The publisher is the declared publisher id when both revisions declare one, otherwise the manifest `author`. It is a notice only: what is admitted is unchanged.

- Preserve saved tool grants. Ask before sending subscription confirmations, managing member access, and deleting shared exports.

- `readImageHeader` now reads GIF and WebP dimensions as well as PNG and JPEG.

- Payment card numbers are now masked in recorded tool results, run failures, native tool events and saved tool history, while email addresses, phone numbers and ids stay readable. A card is also masked when its expiry date or security code follows it, and very long JSON results no longer overflow the card scan. New: `redactStandaloneCardNumbers` for this stricter card check (`redactCardNumbers` behaves as before), the `redactCards` redaction option, and `createHelperProcessSupervisor` to restart a helper process with backoff and a retry limit.

- Record anonymous page-view counts locally in the standard observability server. Use a shared per-user trace location when a host omits its data directory. Report when retained page timings cannot supply a view count, and populate the version selector from retained versions.

- Deliver browser crashes and failed work ahead of routine events, preserve recent errors and failed jobs under trace size pressure, and let hosts set SQLite trace durability.

- Route native OpenCode shell and patch deletes in ACP sessions and standalone runs through the existing delete approval card. Other tool calls continue under OpenCode's configured permissions. Require the delete approval hook to be ready before a managed chat turn starts.

- - `createForwardingIncidentReporter` now forwards `describe` as well as `record`. A record-only
    reporter can still be bound; `describe` then throws.
  - The line `createJsonConsoleLogger` writes for a failed diagnostics sink now has `errorCode`, so it
    reads back as a structured log record.
  - `planMessageFork` takes an opt-in `boundedScan`: it stops at the selected message and never reads a
    later one. `projectAcceptedInputMessages` takes `throughId` for the same early stop, and no longer
    reads the text of a user row that has no events.

- `@jini-ai/core/primitives` exports `exponentialBackoffMs`, used by the retry delays in these packages. Delays are unchanged.

- `@jini-ai/core/primitives` exports `sha256Hex`, and chat and search use it instead of their own copies. Digests are unchanged.

- Clearing the max-tokens limit in model settings now saves `maxTokens: null`, which the execution-credential route accepts and passes to the host writer. Hosts must clear the stored limit on `null` and leave it alone only when the field is omitted.

- Use call arguments and browser steps when evaluating tool approval cards.

## 0.7.64

- A call that deletes and also changes access still asks while the Delete card is on, with the access card off.

- A delete or payment named only in a tool call's arguments (`operation`, `action`, `op`, `command`, or `method: "DELETE"`) shows its approval card again, and `generate_media` shows the spending card. Reads, ordinary writes and free media generation stay card-free.

- Keep the browser origin and current route pattern on recorded window errors. Recognize retained window errors whose recorder only saved the operation. Join tool failure reports to their AI trace receipts, retain the tool name, and omit recorder-generated stacks. List different recorded error messages in distinct groups.

- Keep well-formed UUIDs readable during credit card redaction, including when a card number appears beside one.

- `members_request_magic_link`, `newsletter_send_test` and `newsletter_resend_confirmation` are now declared as publications and show a confirmation card before anything is sent. A declined, expired or abandoned card sends nothing, and an unattended run is refused. Host action: `members_request_magic_link` and `newsletter_resend_confirmation` now need `approvalToolHandler` in their registration deps and the assistant surfaces passed to the builder. A host that does not supply them gets a `..._NO_CONFIRMATION_CHANNEL` refusal from those two tools and nothing is sent. `newsletter_send_test` uses the approval port the delivery tools already require.

- Show recorded AI model turns and named tool steps in trace details. Compare total prompt input across agent runtimes using a cache-inclusive count. Expose recorded application versions for release comparison through the observability reader and HTTP API. Read stored machine load beside page views, persist run sampler processor readings, and sample the host’s live agent inventory when supplied.

## 0.7.63

- Apply the host approval policy to plugin contribution tools: `attachPluginContributionTools` accepts `applyApproval`, `registerEnabled` passes it on, and deleting and paying tools always ask once. A scheduled paying call to such a tool shows only the payment card.

## 0.7.62

- `chat.select_agent` runs without a confirmation card by default. Hosts that want one set `requireAgentSelectionConfirmation: true`; a capability that declares `requiresConfirmation` itself is still gated. The frontend session header names are exported as `FRONTEND_SESSION_HEADERS`.

- Approval card rows name arguments in words ("Reply to", "Draft › Body text") instead of raw keys. `approvalFieldLabel` and `approvalPathLabel` are exported from `@jini-ai/core`. A tool's schema titles still take precedence.

- Approval cards label arguments with the schema title or a readable name, never the raw argument name. Core adds `approvalArgumentLabel`.

- Faster module loading: the large `exports` maps now use wildcard patterns. The same subpaths resolve to the same files, and private modules stay unimportable. Tools that enumerate `exports` keys directly will now see patterns.

- Add `ExportWarning` and an optional `warnings` list to the export run snapshot and the admin publish outcome.

- Server log buffers take `redact`, `decode` and `maxMessageLength` and can be subscribed to; log files take `redact`; `readLogFileEntries` and `readStructuredLogRecord` are added. New: `createJsonConsoleLogger`, `createLocalIncidentReporter`, `createForwardingIncidentReporter`, `asyncRoute`, `addNullable`, `allowedOriginsFor`, `toAgentPluginToolId`, `confirmationChoiceInterrupt`, `createConfirmationDelivery`, `parseWhyCommentsDiff` and the lost-comment helpers. `extractPostPlainText` takes `maxChars` and `spacing`; `planMessageFork` takes `limits` and `buildForkSeed` a `sourceHref`. Defaults are unchanged.

- Ask for a spending card on paid media generation named `create_*`, `make_*`, `text_to_*` or `image_to_*`, as `generate_*` already does.

- Ask for a deletion card on "Move to Trash" and "Move to Bin". Export `TRASH_BIN_NAMES`, which computer use now shares.

- Tool call approval now asks for more calls that delete or pay: emptying a bin, `rm`, unlinking files, and deletions or payments that an executor names under further keys or inside JSON text. These further places add no card for posting, access or other changes.

- Start-up timing now splits the provider wait into `stream.cli-startup` (spawn to first CLI output) and `stream.model-wait` (first output to first response).

## 0.7.59

- Tool search reads "isn't", "isn’t" and "isnt" as the same word, so catalogs no longer need both spellings.

## 0.7.58

- On Windows, a Claude Code install launched through a `.cmd` shim now gets a live session, so the delete approval card is shown instead of the run being refused. The shim quoting also keeps backslashes that come before a `"` or `%`.

- Keep first-token timing with content capture off, record startup stages through the configured trace port, and surface standalone tool failures on their run's trace. The AI run result also indicates when a successful reply had tool failures.

- Close gaps in credential redaction: custom auth headers, quoted Digest parameters and URL userinfo in local diagnostics, more field name aliases, camel-case activation code parameters, keys joined by an underscore, and a slow scan of long dashed text. A mail address answering a field that only mentions a credential is kept.

- The ECharts chart provider draws three more kinds: `funnel`, `heatmap` and `combo` (bars with lines on a second axis, named through `axes.y2`). `chart.spec` refuses data these kinds cannot draw with a specific reason, and other providers leave them to the data table.

- Local redaction (`redactText`, `redactLocalText`, `redactJsonValue`) now masks every value held in a list, object or cookie pair under a secret name, not only a plain `name=value`. `redactSecrets` takes `containersOnly: true` for that subset of its rules.

- A run that can not show the native delete approval card is still refused, now with a message that says why (`DELETE_APPROVAL_UNAVAILABLE`). A new agent behavior switch, `allowDeleteWithoutApproval` (off by default), lets the user run it one-shot instead; the chat then shows a `native_delete_approval_unsupported` notice. The assistant can change the switch only through the user's confirmation card. A host that builds `AgentBehaviorSettings` itself must add the new key.

- Retain masked native failure diagnostics, observed child-thread outcomes, and the reason a watchdog or host shutdown ended a run.

- Leave the error reference out of a message when no incident was recorded, instead of quoting the all-zero placeholder.

- A tool call now reaches the local AI trace when it is asked for, with no end time, so a call waiting on a person is visible while the run is still live. Sinks opt in with the new `toolStarted` method.

- Keep explicit provider token totals in saved replies and model traces. An ambiguous zero from a runtime that uses it for missing prices remains unknown.

- Let a scheduled command approval distinguish a decline from an expired approval.

- Scheduled actions can bind a tool and destination while allowing selected content fields to change, up to an approved call limit per run. The shared schedule form shows the content setting, which defaults to on. Turning it off makes changed input require approval again. Scheduled payments with these grants require a spending cap and separate approval for each payment.

  Host steps

  1. Pass `routineToolContentPolicies` to `RoutineService` for each eligible tool. Supply its explicit destination fields in `targetFields` and its content-only fields in `contentFields`. Include a tool only if its destination is determined by the fixed inputs across all approved calls.
  2. Show the shared schedule form or bind your schedule editor to `grants.allowContentChanges`. Treat an absent value as on. Preserve the value when editing other grants.
  3. Propose `varyingContent: { fields, maxCallsPerRun }` on each eligible approved action alongside the tool ID and complete reference input. Show the fixed destination, fields that may vary and the call limit before granting approval. Forward the same `actionGate` and `spendGate` on the scheduled run's `RunRef` for each call, including delegated calls and legacy run handlers. Supply a spend ledger for durable payment caps.

- A refused tool argument now says which rule of the tool's schema it failed (maximum, minimum length, format and so on). The rejected value is not repeated.

- Tool search puts the right tool first for "why isnt my site updating when i publish", "turn off the comments plugin" and "turn off comments on the site".

- Count a tool execution once when a runtime and its bridge both report it.

- Say why a Vercel Blob share link is refused and what to use instead. A public Blob download cannot carry `Cache-Control: no-store` or `X-Robots-Tag: noindex`, so the link is still refused. `ArtifactStorePort` gains an optional `unverifiedMessage` that the share service shows in place of the generic verification refusal, and keeps when cleanup also fails. The Vercel plugin no longer suggests adding a Blob token for share links.

## 0.7.54

- The memory warning also watches the JavaScript heap. A heap that grows by `memoryGrowthMb` within an hour is now warned of (`memoryValue: 'heap_added'`), even when the process's resident memory stays under its own thresholds. There is still one memory warning at a time. `createMemoryGrowthDetector` judges the heap only with the new `judgeHeap` option; without it the results are unchanged. `tick` takes an optional `heapUsedBytes`, which the server part now passes.

- Secret masking: mask more list shapes.

- A cut-off private key is masked when its lines are numbered with one space after the number, as vim and `less -N` print them. Other dividers were already covered.

- A header line or placeholder that quotes the BEGIN line of a later private key is now masked together with that whole key.

- Mask additional prefixed credentials in OpenTelemetry exception text and let providers omit exception messages and stacks.

- Show which process is growing in memory: a new optional `readProcessMemory` read, with a route, the `observability_read_process_memory` tool and a "Memory growth" list on the Resources tab. It has one row per process and compares its lowest early and late readings for total memory, the JavaScript heap, external memory, buffers and SQLite. The resource series also gives the lowest reading of each stretch.

- Keep bounded HTTP method and route labels and database operation labels with a space in timing attributes.

- Give tool search more weight to authored intent and exact vocabulary fragments, keep relevant plugin guides from dropping behind three competing tools, and restore audit search terms.

## 0.7.53

- Secret masking now hides a whole quoted value when brackets stand between the label and the quote, including every string of a list, also in indented code. Strict observability masking also hides signed-URL signature parameters and long hexadecimal `key=` values; text a person typed in chat keeps those. Observability also masks such a value after a colon: header names, JSON keys and cookie headers, including `set-cookie` as a list or a single string. A validation message listed under a secret label, such as `{"password":["This field is required."]}`, is now masked too. Nested objects stay readable. An entry of `pageSecretRedactionRules` may carry a `within` pattern; `redactPageSecretText` honours it, so pass the rules to it whole. `@jini-ai/core/redaction` additionally exports `VALUE_OPENERS` and `SIGNED_QUERY_RE`.

- `createObservabilityServer` can run the watch for work that does not stop: pass `warnings: { sink, settings? }`. It counts the work that goes through its recorder, counts the freezes of this process and reads its processor and memory once a minute; `applyWarningSettings` changes the limits while running. The watch also warns about memory: two new settings, `memoryGrowthMb` and `memoryLimitMb`, and `memoryValue` on a warning says which figure it carries. Without the option nothing changes.

- Warnings about storage that keeps growing. Give `createObservabilityServer` a `warnings.storage` probe and each storage it names is warned about when it adds 5 MB or more in each of 3 hours in a row, or 100 MB within one. Both limits are warning settings, `storageHourlyMb` and `storageJumpMb`, which a host that builds a whole `RunawaySettings` value now has to fill in. `createSqliteStorageProbe` is a ready probe for SQLite databases.

- Warnings about work that does not stop are now saved. There is a new signal kind, `runaway_warning`, an optional store read, `readWarnings`, a `/warnings` route and a read tool, `observability_read_warnings`. The SQLite trace keeps them in a new table, `runaway_warnings`, which is made with its first row and cleared and aged like the other signal tables. A store without these keeps working as before. Warnings are not exported. Warnings in `createObservabilityServer` are now on by default when the store can save and read them, and the `sink` option is optional. Pass `warnings: false` to turn them off. The observability page lists them under Resources, and its first tab shows a warning card while one is still going on. The warning limits can be changed while the app runs. Pass `warningSettings` to the page for a form under Resources, and to the observability tools for `observability_read_warning_settings` and `observability_change_warning_settings`. A new `enabled` setting, on by default, turns the warnings off while the app runs.

- Add a watch for work that does not stop. `createRunawayWatch` takes the calls and freezes a host reports and one processor reading a minute, and tells a sink when to show a warning (a call that keeps repeating, a processor that stays busy, frequent freezes), when to interrupt and when the warning is over. The types are in `@jini-ai/core/contracts/observability-module`. It saves nothing and starts no timer.

## 0.7.52

- Mask a cut-off private key whose lines are numbered and divided by two or more spaces, as `cat -n` output looks after a terminal turns its tabs into spaces.

- A host can name its MCP tool server in a CLI settings file that other apps share (Antigravity). The new `mcpServerName` executor option sets the name the run's permission grant is written for, and `createInheritedMcpPreparation` takes the matching `serverName` option for the registration. Both default to `jini`, so nothing changes for a host that sets neither. `assertMcpServerName` is the shared check.

## 0.7.51

- Screen operation attributes before browser delivery, server admission and SQLite storage. Keep labels and measurements, alias conversation identifiers and discard private fields without dropping the record.

- Have AI trace export request error text only while the local store keeps it.

- A model turn now records `firstEventMs`, the time to its first thinking, text or tool event, so a turn that thinks or calls a tool first no longer looks silent until it writes. AI runs show it as "First activity" beside "First text" (formerly "First reply"). `ttftMs` is unchanged.

- Every tool that can stop to ask a person now has a plain title and summary for its approval card, including clearing the recorded trace history.

- Limit diagnostics for unrecognized attribute names and report overflow once. Built-in attribute names keep their exact once-per-name diagnostics.

- Bound timing and failure-evidence candidate scans, alongside job summaries and inferred AI step counts. Report when figures use sampled data. Legacy read-only files can fall back to a bounded scan of recently inserted rows.

- A plugin that ships with the engine or the host now keeps its `jini` publisher id in a host that uses its own identity namespace, with no missing-id warning. The host's own section still wins when present, and plugins that a user adds are read through the host's namespace only.

- Calculate timing and AI failure reasons from the same operations as the counts. Label rows when the read uses a sample of the newest operations.

- `createErrorReporter` takes an optional `randomHex` source. It mints a separate reference for each failure when the ID port fails; core no longer reads the runtime's random source itself.

- Drop and diagnose invalid protected attributes while retaining the rest of the telemetry record.

- Add `redactErrorText` to `@jini-ai/core/redaction`: one masking step for error text saved on this computer. It hides secrets, email addresses, phone numbers and the user folder in paths. A 10 or 13 digit epoch time starting with 1 is no longer masked as a phone or card number by any redaction function. User folders under `/System/Volumes/Data`, `/Volumes/<disk>`, `/var/home` and `/export/home` are hidden without `homeDir`, and a one-segment `homeDir` such as `/root` no longer matches in the middle of a path. The SQLite trace store now applies it to stored error messages and stacks, and takes an optional `homeDir`.

- Improve tool discovery for permission lookups, saving credentials, opening and duplicating pages, and configuring comment and outgoing mail providers.

- Keep conversation correlation local with stable aliases and preserve session lookup for existing data.

- Show the long-chat notice using measured context occupancy when the runtime reports it. Keep the measurement separate from billed input tokens.

- The long-chat notice and the context warning no longer read a reply's summed input count as the size of the chat. They use the last model call's size where the agent reports it (Claude, live Codex) and stay quiet where it does not. Token totals and costs are unchanged.

- Tool search: a request to open, show or go to the plugin screen now finds `page.navigate` first.

- The Sentry and OpenTelemetry adapters now send less. This changes what current users receive:

  - Sentry: an error arrives as its type, its code, its message and source file positions, with keys, emails, phone numbers and home folders masked in the message.
  - Sentry: native crash upload (`crashUpload`) is now off by default, because a minidump holds process memory. A host that uses it must pass `nativeCrashUpload: true`.
  - Sentry: the computer's name is no longer sent.
  - OpenTelemetry: an exception event now carries the masked message and stack, and the code. No cost metric is sent, and token metrics only with `aiFields.tokens`.
  - Both: only a fixed list of attribute names is sent, on errors, spans and metric labels. A host's own attribute names are dropped.
  - Both: a value that does not look like a name from code is left out; an operation then shows as `operation` and an error type as `Error`.
  - Both, and the built-in export: one rule in `@jini-ai/core/redaction` decides what counts as a name (`exportSafeName` and its model, route, host and request forms). A file path, a phone number or a tool name with a slash is left out.
  - Both: provider, model and tool names are sent only when the host passes them in the new `aiFields` factory option. Token counts likewise.
  - OpenTelemetry: no cost and no conversation id.

  Langfuse is unchanged and is a separate choice: with full capture it sends prompts and replies.

- A failed model turn, tool call or agent run now carries its masked error message into the saved trace and into what is exported, at every capture level, while error text is saved. New optional fields: `AiTraceSink.keepsErrorText`, `AiTraceToolCall.errorText` and `ExportedSpan.errorMessage`. Prompts, replies and successful tool results are not affected.

- An error a page reports keeps its name, code, causes and grouped errors, and the error ID the page showed. A page's report never replaces an error already saved under its ID. `ErrorReport` has a new optional `keepExisting` in its context. A row a page wrote under its own ID gives way to a later server report. A malformed name or code, or a chain past the limits, drops that label or cuts the chain instead of refusing the whole batch.

- A large log in a support bundle no longer holds the app while it is masked: the file is masked in windows, with the event loop given a turn between them, and the output is unchanged. A whole JSON document is still masked in one go, because masking by field name needs it parsed. `@jini-ai/core/redaction` adds `redactSecretsInTurns`; the caller supplies its `turn`.

- Use measured sample counts for AI percentiles and processor averages, and display card figures in the same units as tables.

- A thrown error's `cause` chain and `AggregateError` members now go with it, masked: in the stack that is saved and sent, in an exported span's `errorMessage`, and as a `causes` context in Sentry. New in `@jini-ai/core/redaction`: `errorChain`, `thrownCauses`, `thrownMessages`, `thrownStack`.

- Look up one error by its id. The answer says whether it was found, removed by the age or size limit, or unknown, and carries the steps of its trace and the evidence saved with it. The page has a "Find by id" tab under Errors, and the assistant has `observability_read_error`, which adds related server log lines when `serverLogs` is given. Server logs can be narrowed by `errorId`, `runId` and `traceId`; the console tee's new `correlate` option puts those ids on each line.

- An error's name is now checked wherever it is written, including the first line of a stack and the labels of causes: only a name that looks like one from code is written, and `Error` otherwise. A stack that does not open with a safe name and the current message is no longer read for where its name ends: only its last run of frames is kept, under `Error` and the current message.

- A new read, `readErrorOccurrences`, lists the stored errors of one group with their stacks. The SQLite trace reader has it, it is served at `/errors/occurrences`, and on the observability page an error group opens to them.

- Errors now keep their masked message and stack unless the host asks for `errorText: 'type'`. `capture` governs prompt, reply and tool text only, so a `metadata` or `off` capture no longer drops what went wrong. Secrets, contacts and home folders are still masked. A host that relied on `metadata` capture to leave messages out must now set `errorText: 'type'`.

- A reported error now reads as one type in the saved copy, the export, OpenTelemetry and Sentry: the reporter's label, else the error's own name, else its class. The new `reportedErrorType` from `@jini-ai/core/errors/group` is that rule. The OpenTelemetry and Sentry adapters also keep `incident.id` when the id's digits could pass for a card number. A subclass of a built-in error that has its own name reads as that name, also when the reporter labels it by the built-in class.

- Refused export settings no longer stop the app: the host's `onFailure` receives `{ error }`, its own throw is ignored, and the export status says what was refused (`refused`). The export form now says that errors are sent with private details masked. The clear-data tool works again, and the OpenTelemetry port entry can be imported from the published package.

- `createObservabilityServer` can send what it records to an outside service. It is off until the app passes an `exporter` and `exportSettings` that turn it on, with secrets read through `resolveCredential`. What is sent is built from closed field lists: spans, measurements and errors, and model, tool names and token counts only as `aiFields` allows. An error goes with its message and stack, with keys, emails, phone numbers and home folders masked, unless the app saves no error text (`errorText: 'off'`). Prompts, replies and cost are never sent (the Langfuse adapter, a separate choice, is the exception). A library that quotes user input inside its own error message would still have that input sent. An address holding a user name, password, query string or fragment is refused, as is `http://` to any other computer, a header that holds a value outside a short list of harmless names, and a secret's name that looks like the secret. The server gains `exportStatus()` and `applyExportSettings()`. `ObservabilityStoreOptions` gains `onCrashImported` and `processRole`.

- A failed call's output is no longer saved or exported as its error message. Traces keep error text only when its source marks it as an error message. A tool result carries the new `errorMessage` field for that; without it a failed tool call keeps its class, stage, sizes, name and times but no text. For Gemini CLI tools only the file, search and shell error types carry their message; any other type carries only its type name. A run error whose message is a raw response body, reply text or process output is marked `messageIsOutput`, and that text is saved only under full capture. Error messages kept below full capture are at most 512 characters. A provider's own error message can still quote part of a prompt.

- Failed AI runs appear in the error list at default capture. Every failed run is saved as an error with its code, status and exit code, plus its message where error text is kept. A run whose error was reported under an incident id shares one row with that report. A destination with less than full capture no longer receives output that a full-capture destination keeps, and every error message it receives is at most 512 characters. Process output (stderr) is never used as a run's error message, and the local trace file saves text marked as output only as a label below full capture. Known limits: a run that fails before its process starts keeps only a general cause, and can show as two rows (a fix is planned for the next release). A host that calls `reportError` for a run failure without putting that error ID on the run's error event also gets two rows.

- Failure reads say why: timing groups, AI totals and job totals carry the stored error text (most frequent first), when the last failure happened and whether the name is still failing. The page marks failure counts with an icon, shows that detail when a failing row is opened, offers "Copy details" and, when the host passes a target in `reporting`, "Report a problem", and the Overview lists what is failing now. An opened error offers the same two actions.

- Long error names made of words, such as `ConditionalCheckFailedException`, are now sent as they are instead of becoming `Error`; runs shaped like keys or hashes are still left out. An exported error's group id is computed from the thrown type, code and operation, so errors whose names may not be sent stay in separate groups.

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

- Contact details are now masked in every log. Email addresses, phone numbers and IP addresses are hidden, and user folders are written as `~`, in the log buffer, log files, their fields and the error reporter's host record. `installConsoleTee` now masks by default; before, it changed nothing unless the host passed `redact`. Ids, times, ports and version numbers stay readable.

- Add draft type contracts for the reusable observability module at `@jini-ai/core/contracts/observability-module`. The contracts are types only and may still change. `ErrorReport.context` takes an optional `origin`, the part of the app an error came from.

- One error now has one group id, saved or exported. The rule moved to `@jini-ai/core/errors/group`, and export uses it with the app's `appRoot` and `minifiedOrigins`. Exported group ids are now 32 characters and differ from those sent before. `ImportedCrash` has a new optional `groupId`. Root: the store and export each hashed their own facts.

- The observability page shows processor use over time, an Export tab with how the last send went, and a button that clears recorded data after the `confirm` slot says yes. `mountObservabilityRoutes` takes `exportStatus`, and `createObservabilityClient` takes `clear` and `exportStatus`, both off unless set. `ObservabilityTabId` gains `'export'`.

- The observability page keeps a filter's select and choices when it goes back to "All", offers every job state, and narrows AI runs by result (`outcome` on `AiRunsQuery`). Server logs honour the end of the time range (`untilIso`), and an opened error shows its log lines, or those logged around the same time, labelled as such.

- Make the observability page easier to read. A table too wide for its place moves its least important columns into the opened row instead of scrolling sideways; table columns carry that order as `dropOrder`. Times are shown in seconds once the largest figure reaches 10 s, and large figures drop the decimal. Without the host's own `Chart`, a line chart is drawn as plain SVG in the theme's colours, with the figures in a closed list. When the tabs and the filters do not fit on one row, the filters move to their own row above the tabs.

- Page speed per page. The reader gains an optional `readPagePaintTotals`, the routes serve it at `/page-paints/totals`, and the observability page shows it on a Pages tab.

- Add the observability page. `@jini-ai/observability/client` reads the module's routes with the host's own `fetch`, and `@jini-ai/observability/react` (React as an optional peer, with `observability/react/styles.css`) shows the AI and errors tabs. The host can keep the open tab, pass its own parts, add panels and set ranges and locale. The core page contract gains `activeTab`, `onTabChange`, `locale`, column descriptions, sort and cell marks for the table part, and `split` for a tab with a second row.

- Keep the shared page's hook overrides internal, omit chat identifiers from its tool-gap contract, and report recording as inactive when closing begins.

- A page's own telemetry posts no longer fill the trace file. A successful post to the telemetry ingress that takes 50 ms or less leaves no request row and is not exported. A failed or slow one is still recorded. The ingress marks its own answer with the `x-jini-quiet-request` response header, so this works wherever a host mounts it, as long as the host passes response headers on.

- The assistant can read what the observability page shows: one read-only tool per reader method (`observability_read_examples`, `_trace_spans`, `_launches`, `_ai_runs`, `_ai_totals`, `_error_groups`, `_error_occurrences`, `_crashes`, `_resource_samples`, `_resource_series`, `_freezes`, `_jobs`, `_job_totals`, `_startup_steps`, `_page_paints`, `_page_paint_totals`) and `observability_read_export_status`. Each needs `system.read` and is registered only when the reader the host passes as `traceTimings`, or `readExportStatus`, has the read, so a host that already passes a reader gets new tools. No existing tool name changes.

- `recording` on the observability server is now `false` until the store has really opened, so a read-only disk no longer reports that it is recording. The store is asked to open at start. `ObservabilityStore` has optional `open` and `opened`, and the SQLite trace store has both.

- Observability routes and reads: only known query error codes are answered as bad requests; `origin` is required with `ingest`; a request event keeps no query string; the refused-batch code is `observability_invalid_batch`; store options take `homeDir`, `appRoot` and `exactSecrets`; job totals say when the backlog is truncated; start-up steps filter by role and launch; and a store that samples memory by itself is not sampled a second time.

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

- The SQLite trace store records observability signals (run timing and retries, jobs, start-up steps, freezes, page paints, resource samples) through `signals`, keeps grouping facts for errors, and reads them back with `createTraceObservabilityReader` and on `timings`. A job is stuck after 15 minutes unless `jobStuckLimits` says otherwise. The new tables are made on first use and the file stays at schema version 5.

- After a hard kill the number of lost records cannot be known, and it is now said rather than left to look like none. `ObservabilityLosses` has an optional `note`, filled by the server module, and the saved error of a process that ended unexpectedly says that records it had not yet written are lost and are not counted.

- The overview shows an unknown count, not zero, while nothing is being recorded. A stored count of lost records that cannot be read is now shown as such (`ObservabilityLosses.inStoreUnread`), and the card of lost records says what its count leaves out.

- Allow hosts to supply their own row size measure when paging within an output byte budget.

- Recognize equivalent loopback peer addresses and reject malformed address literals.

- A custom-named error reported through the error reporter is saved and exported under its own name, not `Error`.

- Tool search: a plugin guide that ranks above tools matching every word of the query now moves down only past the best three of them. Before, it moved below the last such tool, however weak that match was.

- Report when an enabled plugin could not start, with its reason and error code when available.

- Find installed plugin guidance using its short summary, keep matching action tools ahead of guidance, and distinguish accessibility from access control.

- Query active failure groups directly for the overview. Show incomplete or failed reads with a retry action, and carry job failure-list truncation through to the page.

- Redaction now masks secrets written inside JSON-escaped text (`{\"password\":\"…\"}`, `Bearer \"…\"`) and credentials in URLs written with `\/` or percent-encoding. A URL match no longer runs into the text after it, and times, byte sizes and integer limits are no longer masked as phone or card numbers.

- Redacting many short strings is much faster: each rule is compiled once and checked before it walks the matches, and rules that need a `:`, `=` or `@` are skipped for text without one. What is masked does not change.

- Redaction now leaves `true`, `false`, `null`, `undefined`, a comparison, and the call a declared variable is set from as they are beside a name such as `password` or `token`, and no longer masks the first word of a sentence that follows a tool name ending that way.

- Redaction hides a URL password that holds a raw `/`, `#` or `?`, as in the text of an "Invalid URL" error.

- A large tool result no longer holds the host while it is masked for the saved event: the event loop gets a turn about every 20 ms, with the same masked output. `@jini-ai/core` adds `redactValueInTurns` and `redactSecretsInTurns`. The caller supplies their `turn`, so core holds no timer.

- Add `@jini-ai/core/text/escape`, a dependency-free entry for `escapeHtml`, `escapeXml` and `escapeRegExp`, and use it in the CMS render modules. Importing them no longer loads the whole `@jini-ai/core/text` barrel, which matters to hosts that render themes in short-lived workers.

- A request span can carry its database work: how many calls and how long they took (`db.query_count`, `db.query_time_ms`). A host that measures them passes them when the request ends, or calls `markRequestDatabaseWork` with the tracking middleware. Slow requests and a trace's steps show "Database calls" and "Database time" when present, and the export sends the two numbers.

- Share disk space checks between database backups, snapshots, and media writes. Recognize filesystem quota and SQLite storage exhaustion without exposing driver messages.

- `createStartupStepRecorder` (from `@jini-ai/observability/server`) saves an AI run's start-up stages under that run's trace; give it to the agent executor's `startupSpanSink`. `FinishedOperation` gains an optional `traceId`, which the SQLite trace port honors when there is no `traceparent`.

- Include the total dropped reference count in static export reports and show when the report contains only a sample.

- Retain single-line agent display names that contain spaces in telemetry attributes.

- `exportSafeHost` keeps a loopback address such as `127.0.0.1`, so exported data can name a server on the same computer. Every other numeric address is still dropped.

- Carry tool-vouched record identifiers in structured validation errors, with bounds and secret checks. Keep error messages subject to normal redaction.

- Clearing the recorded history is declared as a `policy` approval, so a host whose approval policy asks for deletes asks once, with its own card. Without such a policy the executor still asks.

- Rank the slowest operations after filtering for groups with enough timing samples.

## 0.7.50

- Report declined batch items separately from succeeded and failed items.

- Allow chart columns to declare date, currency, percent, or plain number meanings and how missing data is drawn. These meanings format axes, tooltips, and table values consistently.

- Percent series declared on different scales now share one plot scale in the ECharts and Recharts providers, so 0.5 and 50 are both drawn as 50%. New `chartPlotSpec` does the rescaling.

- A saved connector that is signed out keeps its sign-in button after a reload. Only a connector with a catalog name is looked up in the catalog; a connection id is never sent. To keep that name in the hosted store, add a nullable `catalog_listing_id` text column to the external MCP servers table and pass `keepsListingId: true`; without it, the button is built from the saved address.

- A tool call the person declined now shows as cancelled instead of done, and an older batch item that recorded a refusal as successful is no longer counted as completed.

- A refused turn is headlined with the server's own sentence; the error code and HTTP status follow in the details. `failureReason` now puts that sentence on the first line, and keeps the code line first when there is no sentence.

- Live key masking no longer holds back the last letter of an ordinary word (such as the "e" in "guide") when no key can start after the character before it. Keys split across chunks are masked as before.

- The menu editor no longer builds trees deeper than the server saves: drags and "+ child" stop at the nesting limit (5 by default, `maxDepth` on `useMenuEditor` when the server's limit differs). Menu items can now be moved under another item, or to the top level, from the keyboard. An empty `children` list no longer counts as a level in the menu depth check.

- Carry attribution from trusted write channels into post and taxonomy history, member removal, and content events. Older writes with no attribution stay unknown.

- Secret redaction now also masks the value when a secret label is the last part of a longer name (after `_` or `-`, or a camel-case step), recognizes secret access key names, masks every pair of a cookie header under such a name, treats `PGPASSWORD` as a label, and masks the whole of a value wrapped in escaped quotes. Ordinary names and values are left as written.

- Check a settings group reset against the same keys the reset clears. `@jini-ai/core/settings` exports `listNamespaceResetKeys`, and a reset at a scope a dedicated setting does not have is no longer refused.

- `isSameOriginBrowserWrite` takes an optional `expectedScheme`, so a host that knows the scheme the browser used can refuse the other one. Without it the check behaves as before.

- Return a cancellation result when someone declines a protected settings change so its card can show Cancelled in saved chats.

- Clearing the trace history asks once. `observability_clear_trace` now declares `confirmation: 'policy'`, and `applyApprovalPolicy` leaves `requiresConfirmation` off a `'policy'` tool when the host asks for its declared class, so its card replaces the executor's gate.

## 0.7.49

- Show each approval card of a batched call with its own outcome, also after the chat is reloaded. A card from an older chat that cannot be matched to an item reads "Cancelled" only when that is certain, and "Done" otherwise.

- Format fractional chart values as percentages on axes, labels, and tooltips with an optional percent style.

- Expose reported base input and output token rates as optional model metadata when the CLI provides them. Unknown rates remain absent, and older CLIs can still list models without pricing.

- Export the unavailable incident ID from the error-ID module while keeping the reporter export available.

- Set or clear a video's WebVTT caption asset, language, and label from the media details dialog.

- Record explicit HTTP refusals and failures with the correct operation outcome while preserving incident ownership.

- Allow mail ledgers to retain a bounded, cleaned provider failure message alongside its code. For the SQL adapter, add the nullable error message column and opt in on both the ledger and retention pass.

- Refuse duplicate note creation with HTTP 409. Set `replace: true` to deliberately replace an existing note and receive HTTP 200.

- Mask private key blocks in numbered output, including when a line arrives across multiple stream chunks.

- Let a draft page's automatic address follow its title until the address is edited or the page is first published.

- Show the provider message and a warning for a partial static publish.

- A private key that is cut off before its END line is masked again when each line starts with a line number, as file views and searches print it. This covers a tab, an arrow, a bar, a colon or a dash after the number, in whole text, in streams and line by line.

- Let daemon tool registration log and quarantine individual unclassified tools. Runtime domains can opt in with `skipUnclassified` while strict checks still fail by default.

- Show the old and new publisher when a site plugin replacement declares a different publisher, including at preview, install, and activation.

- Show consent warnings in the results of static publishing and export while preserving the successful outcome.

- Rank a tool’s authored search question ahead of results that match only parts of the request.

## 0.7.48

- Tag new pagination cursors for the list that issued them and reject cursors tagged for another list. Existing untagged cursors can still resume pagination during an upgrade.

- Tools can look up names for the owner's confirmation card. A failed or slow lookup keeps the existing description and the approved input stays unchanged.

- Allow guest cleanup of ownerless uploads on hosts that also support authenticated uploads. The disk store reports how many attachments it removed.

- - `runOperation` takes the caller's `signal`. When it has aborted and the work throws that abort, the
    operation ends `cancelled` and nothing is reported. Any other failure is still reported.
  - Page executors in `createFrontendSessionBridge` get `{ signal }` as a third argument, so they can stop
    when the call is cancelled.
  - `sniffBinaryMedia` names HEIC, TIFF and Photoshop files, recognizes fragmented MP4, and reports Apple
    M4V as video instead of audio. Check your own list of accepted types: these files used to give
    `undefined`.

- Chart specs take `format.precision` (and `axes.*.format.precision`), the most fraction digits a chart label shows. With `notation` set too, a donut's centre total reads like its legend and tooltip. The data table still shows exact values.

- Codex token usage now describes the reply it is attached to. A live chat reply counts all of its model calls, not only the last one, and also reports `lastCallInputTokens`, which the context-size notices use. A resumed one-shot Codex run can only report totals that include earlier replies; its `usage` event is marked `includesEarlierTurns`, the reply shows the figure labelled as such, and it is not added to other replies' counts.

- Browser timings are now stored with the duration the page measured, not about 0 ms. Adds an optional `ObservabilityPort.recordFinished`, percentile and slowest-span reports over the SQLite trace file (`readTraceTimings`, `readSlowestTraces`, `trace-run.mjs --timings`), and two read-only assistant tools. `openDefaultLocalTrace` accepts `capture`. SQLite trace provider retention now trims the oldest rows of the whole file, not only those of its own app, scenario and commit, so an older commit can no longer force out the newest rows.

- `createRunLifecycle` takes an optional `readExactSecrets({ runId })`: the values it returns are masked in a run's failure text, `finish()` reason, stderr events and MCP bridge probe output on top of the built-in patterns. If it throws, the run goes on, the failure text is left out and `onInternalError` hears of it once per run. While it is set, the end of a stderr chunk that could be the start of a secret is logged with the next chunk or when the run ends. Where failure text is cut to length, the word the cut broke is now left out too (`[cut]` when nothing else remains), and text is redacted before the final cut. The run log's head and tail limit on agent stderr no longer cuts through a word either. `@jini-ai/core/redaction` exports the cuts as `keepTextStart`, `keepTextEnd` and `dropBrokenStart`.

- Request spans join the trace named by a valid incoming `traceparent` header, and all-zero ids are rejected. `RequestTrackingOptions` takes an optional `traceparent`, and `traceIdsFromTraceparent` reads one. An incoming request is recorded even when its header says the caller did not sample it. The OpenTelemetry port now implements `recordFinished`, so finished work keeps its own start and end times and its named parent; its span ports take an optional `startTime` and `endTime`.

- Keep email and username drafts open and explain how to reload when someone else has changed the user.

- Ask before built-in browser actions when tool approval is enabled. Reading and navigation stay quiet. Site approvals last one turn, and uploads, scripts and shortcuts require a fresh answer.

- Hosts can supply a native delete approval port to review shell commands and file removals before execution. Directory grants expire with the turn, and external targets require review.

- OpenCode's `configuredProviders` now includes providers that are absent from its settings files but appear in its live model list, such as one set up by an environment variable. They carry `source: 'cli'`. `ConfiguredModelProvider.source` is now `'config-file' | 'cli'`.

- Claude live chats can ask before the person's own MCP tools spend, post, send or delete: pass `personalToolApproval` to `createAgentExecutor`, and `approvedSchedule` on a scheduled run so calls approved with the schedule are not asked again. No answer refuses the call. Launches that can not ask report a `personal_tool_approval_unsupported` status. Without the option nothing changes.

- Add an optional approval port for calls to the person's own MCP tools (`PersonalToolApprovalPort`, `askPersonalToolApproval`), a classifier for which calls spend, post, send or delete (`classifyPersonalToolCall`) and a gate that shows the federation approval card for them (`createPersonalToolApprovalGate`). Nothing calls the port yet, so behaviour is unchanged.

- The HTML source formatter no longer indents everything after a `<pre>` block one level deeper.

- A `BEGIN PRIVATE KEY` line with no `END` line no longer masks everything after it. Only key-like content following the header is masked, so prose and code samples that mention the header keep their text. A block with an `END` line is masked as before.

- Purging a user now removes the frozen permission snapshot policies that belonged to that user's API keys. The Members screen can load members past the first page with "Load more". Finishing a newsletter send no longer overwrites a pause, and deprecating, reactivating or tombstoning a content type now reports a version conflict when another edit committed first.

- Show full recipients and subjects with scrollable, expandable message text on approval cards. Keep the redacted input available for review.

- Redact complete sensitive URL path segments that contain punctuation while preserving surrounding prose.

- Redact credentials in labeled URL path segments.

- Reset saved settings from both platform and site definitions in the selected scope, clearing each setting once.

- Undo approvals can display Trash labels that need redaction or a fallback name while preserving the exact target binding.

- Recorded SQLite queries now name their operation and table when the SQL quotes the table (`"x"`, backticks or `[x]`), qualifies it with a schema (`main."x"`), or starts with a `WITH` list. A table is still reported only when the host lists it.

- Record SQLite streaming queries when consumption ends, including early return and driver failure.

- A late 401 from a call still using an old token no longer erases the token stored by a later reconnect. `reportAuthFailure` takes an optional `failedAccessToken`; hosts should pass the token the refused call used.

- `createStreamingRedactor({ vendorKeys: true })` masks provider key shapes and private key blocks while still returning text during `push`, so a live reply can be cleaned of keys the host does not know. It can be combined with `exactSecrets`. `redactVendorKeys` is the batch form; the vendor key list now lives in core and `redactSecretShapes` uses it. For hosts: a run of 4096 or more key characters that contains a key prefix (for example a long base64 blob starting with `eyJ`) is masked live but not in the batch result; `maxHold` raises that limit.

- Timing reports, the slowest-span list and their examples now read the last 24 hours unless `since` is given (`since: 0` reads everything), use an index on span start times, and a report ranks at most the newest 200,000 rows, setting `truncated` when it left some out.

- The local trace can be emptied: `openAppTrace(...).clear({ before? })` removes all rows, or those from before a time, and returns the disk space while the app keeps writing. New assistant tool `observability_clear_trace`, which asks for approval before it runs; pass `clearTrace` to enable it.

- New `readTraceLaunches` reader (and `readLaunches` on the timings reader) lists process starts and which ones ended unexpectedly. The timing, slowest-trace and example reads accept `appVersion` and `arch` filters.

- A trace that is off now marks its timing and launch reports `recording: false`, so a screen or tool can say recording is off instead of showing the empty report as if nothing were slow.

- Run traces: a tool call made through a CLI bridge is counted once, the default session id no longer holds a structured launch ref (which can contain the user message), and a delegated tool failure records one incident, not two.

- `readTraceSpans({ path }, { traceId, limit })` returns the spans of one trace, oldest first, as `{ spans, truncated }`, for a drill-down from a timing report. Readers from `createTraceTimingsReader` have it as `readTraceSpans`; it is optional on `TraceTimingsReader`. It applies no time window.

- Undo previews can identify items that will move to Trash. The approval card lists only names from eligible records and keeps restoration data private.

## 0.7.47

- A CLI rescan in Settings or in the chat dock now reaches the other one, and other open tabs, at once. Before, the dock's model picker could keep its old list for up to 15 minutes.

- Export `redactCardNumbers`, which masks only Luhn-valid card numbers.

- Deleting an external MCP server can now take effect without a restart: pass the optional `notifyRosterChanged` to `externalMcpDeleteRoute`. The delete response's `restartRequired` is `false` when that succeeds, so its type is now `boolean`.

- `CommandHistoryStep` no longer refers to an unexported interface, so an app that exports a function returning it can emit declaration files.

- Known trackers are held until consent, even when nobody declared them. A declared script for a listed host now gains that host's category, and with the banner off it stays paused (readiness code `KNOWN_TRACKER_PAUSED`) until `hostChoices` says `keep` (a kept tracker loads without asking, whatever category was declared); `heldWhenConsentOff: false` no longer releases it. The new `holdTrackerTags` helper (`@jini-ai/cookie-consent/site/hold-trackers`) holds pasted tracking tags in page HTML without changing their bytes.

- Owner decisions about trackers are kept in the consent policy. The new service method `decideHost` records Keep, Ask or Remove for a known host and publishes it without changing whether consent is on and without publishing an unpublished draft. `ConsentConfig` gains `hostChoices` and `enabledSource`; `siteConsentEnabled` resolves an automatic on/off against the site's held items.

- Add `describeChildExit`, which puts a child process's exit code or signal into plain words without guessing at the cause.

- Agent detection now passes each model's `identityKind` and `resolvedId` to the admin, so the model picker lists an alias and the model it resolves to as one entry.

- `@jini-ai/diagnostics/log-file` adds `createRotatingTextLogSink` for plain lines, with the same rotation, size limits and file permissions as the JSON sink. The JSON and incident sinks take `fields`, the host's own values, and store them redacted. `createPrivateKeyLineRedactor` is now also exported from `@jini-ai/core/redaction`.

- Trash can keep its registry in JSON files an app already has (`@jini-ai/cms/trash/adapters/file-registry`), read in place with no migration. The host passes `withFileLock` and `writeJsonFileAtomicAsync` from `@jini-ai/platform/fs` as `io`. Retention can be `"forever"`, so entries stay until someone deletes them permanently; the list tool then reports no removal date, and the admin trash screens show "Kept until deleted". `daysRemaining`, `trashDaysRemaining` and the trash page's `retentionDays` can now be `null`.

- The "Invalid command arguments" message now names the first three bad fields and what is wrong with each, then "And N more.". Received values are not included. `commandIssueSummary` is exported from `@jini-ai/core`.

- Secret redaction no longer slows down badly on large text with many unclosed quotes (such as JSON that was cut short) or many `key=` labels in one unbroken run. What gets masked is unchanged.

- `pageFromOverfetch` and `pageFromArray` take `maxBytes` to cut a page by output size as well as row count. Only whole rows are returned, with the cursor for the first one left out; a single row larger than the budget is returned alone.

- A page action refused because no tab is bound to the run now uses the host's wording from `createLostFrontendBindings().wrap`: the lost-binding message, or `frontend_disconnected (retryable)`. The refusal explanation also survives a copied descriptor. The call is still refused. Hosts using `createFrontendControl` and `wrap` need both packages updated. An empty or non-string bind token now counts as no token, so it reads as a disconnected tab and not as a lost binding.

- Members can be created and re-enabled: admin routes `memberCreateRoute` and `memberEnableRoute`, the `enableMember` write, and the `members_enable` agent tool.

- A call to a tool with an object input schema that sends no input is now read as `{}` instead of being refused. `null`, arrays, strings and numbers are still refused, and missing required fields are still reported.

- A failed OpenCode run now says why (usage limit, empty balance, sign-in) when OpenCode wrote the reason only to its own log.

- Retired runtime ids are listed once, behind `isRetiredAgentId`, which the chat picker and the agent routes share.

- Add `StorageFullError` (507, `INSUFFICIENT_STORAGE`, free and needed MB) and `assertFreeDiskSpace` in `@jini-ai/platform/fs`. `DatabaseDiskSpaceError` now extends it; its name, code, status and message are unchanged. `StorageFullError` also takes an optional `cause`, and `freeBytes` may be omitted when unknown; the message then leaves it out.

- `createStreamingRedactor` takes `lines: true`, for output that may never end: each finished line is redacted and returned straight away, and a line longer than `maxHold` is cut with a visible `[cut]` marker. The default is unchanged.

- `stripControlSequences` takes an optional `sgrOnly` flag that removes only colour and style sequences.

- Approval cards show what is being approved. Without host details every argument is an open row (up to 12, then "N more fields" next to Details). With host details, long text they left out is added and other missing arguments are named. Values under secret-like names are replaced by their length, HTML messages show their text above the source, and only text that is entirely CSS rules is treated as CSS.

- Registering a tool whose approval is `confirmation: 'policy'` without `applyApprovalPolicy` now logs a warning, because it runs with no approval card.

- Files dropped inside folders now keep their relative path through upload and claim (`relativePath`), so same-named files stay apart. The upload route refuses absolute paths, `..` segments and control characters.

## 0.7.46

- When an assistant uses a post or page id that does not exist, the error now says to look the id up with `content_post_list`.

- The slide, header and footer HTML boxes show their markup indented, one element per line. Opening a slide does not change its saved HTML. `prettifyHtml` moved to `@jini-ai/core/text`. It now also indents SVG shapes and keeps an empty element on one line. `@jini-ai/admin/pages/lib/prettify-html` still exports it.

## 0.7.45

- Report a lost Claude, Codex or OpenCode CLI session as `details.kind: 'resume_failed'` on the run error, the kind ACP agents already use. Agent definitions can classify it with `isLostSessionError`.

- Tool descriptions for `media_convert_video`, `publish_content_publish` and `source_control_execute_commit` no longer say the call waits for approval. The host decides that, so the text is now true with or without an approval card. `@jini-ai/core` documents what each `approval.confirmation` value means for hosts.

- Accept and read UTF-16 text files that start with a byte order mark, such as tab-separated CSV exports from spreadsheet apps and ad platforms. `detectUnicodeEncoding` in `@jini-ai/core/text` names the encoding.

## 0.7.44

- Codex resume now applies the launch's approval policy and sandbox. `LiveBinding.launch` carries the invocation arguments.

- Add `@jini-ai/core/recoverable-lazy`. ui-kit and the user-management screens bind it to React, so their behaviour is unchanged.

- Publish `@jini-ai/core/tool-description` and `@jini-ai/core/tool-arguments`. The cms tool registrations import these leaves instead of the core root.

- `openDefaultLocalTrace` accepts `retention: false` (keep every record) and an `onFailure` callback; the README now says bundled apps must declare `better-sqlite3`.

- `openDefaultLocalTrace` accepts `scenario` and `commit` tags (also on `LocalTraceOpenOptions`).

- Fill missing tool metadata fields from reviewed declarations while keeping authored fields.

- Raw routes that answer their own 5xx after the failure was recorded now reach the client unchanged, with one incident record instead of two. New export: `markOwnedRouteAnswer`.

- Restore everyday search keywords and example requests in core tool metadata.

- A schedule can carry `grants.actions`, the exact tool calls its owner approved up front. A scheduled run makes each listed call once without another confirmation card. A different tool or input, a repeated call, a payment, an access grant, a manual run and an interactive run all still ask. An agent needs the owner's approval to add these actions, or to change the job, prompt or schedule they belong to. Hosts forward the new `RoutineJobContext.actionGate` on the run's `RunRef`, next to `scheduled` and `spendGate`.

- Document that the `spends-money` member of `AgentToolSideEffect` (added in 0.7.43) needs an entry in every exhaustive `Record` or `switch` an app keys on that union, with an explicit approval before the tool runs.

- A tab whose build was replaced is no longer reloaded automatically. The view shows the failed import and a Reload button, also for Vite's "Unable to preload CSS" error and for lazy views under a plain `KitErrorBoundary`. `tryReloadStaleChunk` is deprecated and refuses to reload a hidden page.

- Provide a shared typed tool permission refusal with a structured permission field.

- Add opt-in PII redaction for unlabeled numbers in structured values.

- `AgentToolSideEffect` gained the member `'spends-money'` in 0.7.43 without a note here. An app with an exhaustive `Record<AgentToolSideEffect, …>` or `switch` over the union stops type-checking until it adds a `'spends-money'` entry. Treat it as the app's most guarded effect: the tool spends real money, so require an explicit approval before it runs (for example, `'spends-money': 'destructive'` in an effect-to-risk map).
- Add a shared stale-chunk classifier and a per-tab, per-URL reload guard for browser lazy loaders.

## 0.7.29

- Rank the in-memory tool catalog with BM25-style IDF per unique query term, so a term common to most ids no longer outranks a rare term in a description.

## 0.7.28

- Release 0.7.28. No functional change in this package; versions move together.

## 0.7.27

- Remove the dead `connection-tool-cap-reached` member from `AdminToolRefusalReason`; the per-connection tool cap was removed, so nothing emits it.

## 0.7.26

- A tool result's image can now be a reference to a stored file instead of inline base64: `ToolResultMediaBlock` gains `{type:'image', mimeType, url, byteLength?}`. The chat tool card loads it from its `url`, lazily, and only for http(s) or same-site paths. Inline images render as before.

## 0.7.24

- Add `shortAgentVersion({ raw })` (contracts/agents): the short display form of an agent CLI's `--version` line. It returns the first dotted release (`2026.9.24`, `2.1.0`), else a git build tag (`vgit.64a0dbb`), else the trimmed first line.

## 0.7.23

- `RoutineRow` gains optional `missedRun` and `tenant`, and `RoutineRunSummary` gains the `skipped` status with optional `missedCount` and `lastSlotAt`. All the additions are optional, so existing consumers keep compiling. (`RoutineSchedule` `once` and `cron` kinds shipped in 0.7.22.)

## 0.7.22

- Regenerate `DATA_TABLE_STYLES` so the dashboard table frame and pagination bar honour the `hidden` attribute.
- `RoutineSchedule` gains `once` and `cron` kinds (type only; daemon support ships in 0.7.23). Exhaustive switches over `kind` need the two new cases.

## 0.7.20

- Add the live-chat contracts, a `defaultReasoning` field on agent and model contracts, and the shared dashboard table stylesheet (`DATA_TABLE_STYLES`) with number-formatting helpers in `@jini-ai/core/text`.

## 0.7.18

- Updates error ID handling and the cookie consent contract used by bundled providers.

## 0.7.17

- Adds optional `cliVersion` to `RuntimeBuildOptions` and `AgentLaunchResolution`: the first line of the last successful version probe for that host and executable.

## 0.7.16

- Adds the shared approval card contract: target preconditions and retry.
- AI traces carry the host request trace as correlation.
- Clearer tool-routing hints in descriptions; adds agent navigation types over the host route table.

## 0.7.15

- Raises `APPROVAL_WAIT_TIMEOUT_MS` to 30 minutes.
- Caller-passed exact secrets are masked as whole tokens at any length; secrets of 12+ characters are also masked when glued into other text. Ordinary words are no longer mangled ("I [REDACTED]ded").
- Adds frontend-control metadata for `page.scroll`, `press_key`, `go_back`, `wait_for` and `upload_file`.

## 0.7.14

- Adds filesystemAccess to RuntimeBuildOptions / AgentExecutorRunInput.

## 0.7.13

- Add `personalMcpExplicitlyOff`, the one shared check for "personal MCP is off". `mcpIsolation.perRun` claims now carry an `isolatedArgs` verifier.

## 0.7.19

- Align tool confirmation metadata and the published provider runtime.

- Minted error ids always contain a letter, so redaction can no longer mask them as card numbers.

- Weight ID, description, keywords and usage notes separately in enriched in-memory tool catalogs while preserving legacy ID-and-description scoring.

- Preserve required single-call fields in discovery signatures for JSON-serialized batch schemas, regardless of schema alternative order.

- Fix command validation and pilot registrations so missing or invalid examples never disable a tool with a valid input schema. Invalid examples are dropped with a host diagnostic. Invalid calls still report field problems in plain words before dispatch.

- Allow tool registrations to declare literal capability names for catalog lookup.

- Export `redactValue({ value }, options)` as the single structural redactor for tool results. It honors `toJSON`, converts BigInt to strings, and replaces circular references without dropping repeated non-circular values.
- Generate command examples using shared property types and constraints across JSON Schema composition arms.
- Redact string values and exact secrets in JSON keys. Under credential labels, preserve structure and mask non-empty strings and numbers, except in recognized authorization and cookie settings.
- **Behavior change.** Batch items report input repair notes in an optional `notes` field beside their unchanged result or error.

- Add optional post-render selection acknowledgement and host operation identity to shared page and tool contracts.

## 0.7.6

### Changes

- Add shared typed refusals and incident receipts, and isolate diagnostic reporter failures.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add shared error reporting, request/reply contracts, settings readers, agent handles, and tool metadata.
- Add workspace-scoped blob collection and media codec contracts, and preserve trusted actors through mutation and revert authorization.

## 0.7.2

## 0.7.1

### Patch Changes

- 873f10c: Adds the `@jini-ai/core/contracts/server` subpath: the types-only `Server` route contract on web `Request`/`Response`. It exports `ServerMethod` (including `HEAD` and `OPTIONS`), `ServerHandler` (handlers get `{ request, params, client? }`, where `client.address` is the socket peer), `ServerRoute` (one route as data, so a host can mount a package's route list) and `Server`. It also fixes route precedence: a literal segment beats a `:name` segment at the first position where they differ, and registration order never decides. Not exported from the root barrel.

## 0.7.0

### Minor Changes

- 41ff2ff: Add host-neutral credential-set contracts to `@jini-ai/core/contracts/credentials`: record, safe
  summary, scope, connection input, token hint, keyring, project half and repository port types,
  with notes on metadata-only reads, private vault context, CAS and trusted ownership. Types only.
- a266ba8: Add `CredentialedRequestPort` and `SourceControlWritePort` to `@jini-ai/core/contracts/credentials`:
  request/target/verify/probe/error-classification and build/validate/plan/commit ports with exact
  result, plan and failure types, plus agent notes on target-before-decrypt, held DELETE, caller-safe
  egress messages and plan-bound commits on the same provider. Types only.
- 27063ef: Add the type-only `@jini-ai/core/contracts/hosted-mcp` contract area: the one canonical hosted MCP connection record, repository, save/view/config/target, sealed payload, connect-start and vocabulary unions, plus `McpBearerTokenSupplier`.
- 6ab1d81: Add the type-only `OAuthFlowOperations` contract and its signature closure (moved from `@jini-ai/oauth`) to `@jini-ai/core/contracts/oauth`.
- 699b478: Expose six type-only contract areas in core and retain existing type exports. Reconcile card contracts with the complete UI presentation shapes so hosts can wire package objects without cross-package type imports.

### Patch Changes

- 8fe045b: `@jini-ai/core/text` exports `parseDescriptorI18n` and the `DescriptorI18n` type: the parser for a contribution descriptor's per-locale text map, shared by every contribution kind that carries translated labels.
- 39cf677: `@jini-ai/core` exports `SurfaceCardsPort` and its card types: a types-only description of the five card builders, so a package that needs a card declares the port and the host passes the builders in.

## 0.6.23

- Security hardening.

# @jini-ai/core

## 0.6.22

- `UserFacingError` and `formatUserFacingError`; `decodeToolInputObject` and `unwrapToolInputEnvelope` for delegated tool input.
- Redaction: whole PEM blocks, merged spans, desktop id and path masking; an unquoted URL secret parameter keeps its enclosing quote.
- `PlanStaleError` carries `code: "PLAN_STALE"`.

## 0.6.21

- `createPreparedBatchHandler`: prepares a complete direct batch before any effect, reusing the approval handler's input snapshot, cap, duplicate detection and cancellation lifecycle, with no review card.

## 0.6.19

- Preserve detached, frozen batch schema symbol metadata in tool exposure snapshots and single-call required-field guidance in plan-mode descriptions.
- Redact complete quoted credential keys and values in inspected and JSON diagnostics, including API keys, cookies, tokens and private keys, while preserving diagnostic context.
- Add universal `formatErrorForLog` diagnostics that retain stacks, codes and structured context, redact secrets and never interrupt recovery for hostile thrown values.
- Redact default settings-stream exception logs through the shared secret policy.

## 0.6.17

### Patch Changes

- Mark required single-call fields in published batched-tool schemas and descriptions while preserving batching and clear missing-input errors.

## 0.6.16

### Patch Changes

- Remove the GitHub Copilot CLI agent: its def, `createCopilotStreamHandler`/`CopilotStreamEvent`,
  account model discovery and the `@github/copilot-sdk` optional peer, the MCP installer's `copilot`
  slug, and its icon. A saved `copilot` agent id no longer resolves (`getAgentDef` returns `null`).
  CopilotKit/AG-UI is unrelated and unchanged.

  Drop peers no runtime entry loads: `express` from core and http-kit (type-only imports; type
  consumers keep `@types/express`), `vue` from ui-kit, `react-dom` from vibecoding.

## 0.6.15

### Minor Changes

- Export async WebCrypto `canonicalArgumentDigest` from `@jini-ai/core/records`, reusing
  `canonicalJson` for identical plugin and host SHA-256 hex digests. Canonical JSON now
  sorts keys recursively by Unicode code point and throws `CanonicalJsonError` for
  non-JSON values and cycles; undefined object properties remain omitted.

  MCP approval fingerprints reuse the core serializer. Existing ordinary JSON
  fingerprints retain their bytes; non-JSON schemas now fail instead of colliding
  with valid JSON, and astral object keys follow the shared code-point ordering.

- Export generic tool-contributor, derived-contributor and paired-registry contracts
  from the existing contribution-registry owner without coupling core to host surfaces.

## 0.6.13

### Patch Changes

- 7479159: Tighten diagnostic identifier exemptions and ignore ordinary header values shorter than eight characters during exact-secret masking (credential headers are masked at any length; exact secrets still match inside other text but never inside a credential label, URL scheme, secret-named query parameter or existing redaction marker, so they cannot split another credential's label). Keep null tool schemas informational. Preserve safe reader refusals for explicit plugin skill/file requests and use host-formatted plugin tool pointers for relevance, deferred instructions, and supporting files (optional for automatic use; omitted when the host supplies none).
- c31264d: Move `canonicalJson` to `@jini-ai/core/records` so packages below devops can reuse it (the infra outbox request digest). `@jini-ai/devops/dns` re-exports it unchanged.
- 0728914: Engine guard clean-up (`pnpm guard` 106 -> 0): layer, subpath-isolation and module-state findings fixed by moving
  shared contracts to their owners instead of reaching across domains. Additive public API: `@jini-ai/core/filesystem`
  (guarded-reader contracts), `useFetchQueryScope` from `@jini-ai/ui` fetch-query (per-provider query scope),
  `@jini-ai/chat/react` re-exports of the accepted-input, run-state and agent-plugin chat-state helpers. The Claude
  filesystem probe cache in `@jini-ai/agent-runtime` is instance-owned. No behaviour change intended; host-facing
  breaks are listed in `owner-store-to-server` and `guard-host-ports`.
- 6ecbdb2: Add opt-in exact-only secret redaction with literal replacement markers, preserving unmatched text and existing policies.
- 63bacc5: OpenTelemetry and Sentry observability adapters moved out of `@jini-ai/diagnostics` into the `observability-opentelemetry` and `observability-sentry` provider plugins of `@jini-ai/provider-plugins`. Removed: the `@jini-ai/diagnostics/observability/opentelemetry` and `/observability/sentry` subpaths and every `@opentelemetry/*` / `@sentry/node` dev and optional peer dependency. The OTel plugin accepts any OTLP/HTTP endpoint plus generic request headers. Packages bundled into plugin artifacts now ship their LICENSE file.

## 0.6.12

## 0.6.11

### Patch Changes

- OAuth accepts a parent protected-resource identifier and forwards the refresh resource; settings definitions are filtered; scope selectors are never id shorthand; secret-named URL parameters are masked by default in redaction.
- Tool inputs apply a sole near-miss and declared input aliases; plugin-load outcomes are reported; `web_fetch` reads SVG/JS as text; `content_read` suggests its resource first; the browser falls back to system Chrome.

## 0.6.10

### Patch Changes

- 22f0619: Export baseline agent-failure token patterns, credential-directory deny
  segments, and local-owner proxy markers for reuse by consumers.
  Preserve existing vocabulary and redaction behavior.
- 82ed2d3: Expose the React-free fetch-query contracts/cache at @jini-ai/core/fetch; UI keeps deprecated direct type re-exports. Build core before UI and publish before consumers adopt the subpath.
- 5a3de86: Add optional `expectedRevisionSeq` options to settings `set(required, options)` and
  `clear(required, options)`. Compare the addressed scope's stored value revision under
  the existing transaction's ledger lock, throwing `SettingsRevisionConflictError`
  with expected and actual sequences on mismatch and rolling back the write and revision.
  Revision 0 represents a missing row; cleared rows retain their revision. Omitting
  the option preserves unconditional writes. Available through `@jini-ai/core/settings`
  and the existing `@jini-ai/cms/settings` compatibility re-export.

## 0.4.9 — 2026-10-22

- 2026-10-22: Provider registry, ObjectStore contract with object_store registry and deferObjectStore, default-on batch tool eligibility, coverage.

- New `./object-store` (also on the root): the one `ObjectStore` contract (put with atomic `ifAbsent` / get→null / head / delete, optional `publicAccess`), `ObjectStoreProvider.create()` returning `ProviderResult`, and `createObjectStoreRegistry()` (contract `object_store`, default `local`). Absorbs cms `BlobStorePort`, capability-providers `StorageProvider`, devops `ArtifactStorePort` and platform `BlobStorage` as views.
- New `./provider-registry` (also on the root): `createProviderRegistry<T>()` — keyed register/get/has/list/getDefault, frozen entries, core registrations throw while plugin contributions are recorded in `refusals()` — plus shared `ProviderResult<T>`, `ProviderContext` and `DomainRequirement` types. Frozen contract: `docs/provider-registry.md`. `contribute()` turns a throwing validator or provider/id getter into an `invalid_provider` refusal; every public method and the `providerOk`/`providerRejected`/`providerUnknown` factories take the reserved optional object.

## 0.4.8 — 2026-10-16

- `applyTargetScope`: one optional `site` input on read-only tools; the host resolves the target and a peer handler/principal, writes refuse a foreign target (3786c8f0).

## 0.4.7 — 2026-10-16

- `requireString`, `requireNumber` and `requireObject` errors list the keys the call actually received and flag unsupported `items[]` batching (a6ac9d7e, c7557838).

## 0.4.6 — 2026-10-14

- Express 5 accepted: the optional `express` peer is now `^4.21.0 || ^5.0.0` (1442d875), so an Express 5 host no longer hits ERESOLVE.

## 0.4.5 — 2026-10-13

- `FetchQueryCache`: a `replace()` that lands after a read's transport resolves but before publication now wins; arbitration and publication share one continuation.

## 0.4.4 — 2026-10-12

- New `./records` subpath exports `isRecord` and `isNonArrayRecord` without loading the core barrel; the root and `registration-kit` keep re-exporting both.

## 0.4.2 — pending release

- Add source-backed `./plugin-directory` publisher identity and live metadata lookup. Warn and omit invalid advisory keywords; scope legacy `unknown/<name>` IDs to each plugin family, with optional family selection for ambiguous lookups.

- Own generic settings at `./settings` and its optional Express adapter at `./settings/express`; keep both out of the root runtime closure. Move the existing permission helper into core, preserving the CMS command denial class through re-export.

- Own the shared surface-exchange interfaces and reserved parameter constants, formerly declared in daemon. Add the `SurfaceAskThenReport` port so UI can consume the existing daemon lifecycle without depending on its runtime.

## 0.4.1 — 2026-10-05

- New `readToolLimit({ input, max, fallback }, { key })`: an absent limit is `fallback`, one above `max` is capped at `max`, and a non-integer or one below 1 throws `ToolInputError` ("'limit' must be an integer between 1 and <max>").
- New `optionalOneOf({ input, key, values })`: a value outside `values` throws `ToolInputError` ("'<key>' must be one of: ..."). Both are additive.

## 0.4.0 — 2026-10-02

### BREAKING

- Canonical primitive ports, JSON/time/HTTP types and tool contracts now live in core; use ./composition instead of ./internal and ./text for untrusted-text handling.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## Unreleased

- Add browser-safe `pathContains` to `./primitives` for absolute lexical paths, with host-selected case sensitivity and complete directory-segment boundaries.

### Shared registration wiring

- Move the domain-independent catalog/input/schema/risk/confirmation registration kit into the root entry, with its behavior contracts. Domain-specific authorization and denial errors remain outside the kernel.
- Use the existing named argument surface directly; primitive, Result and tool catalog types remain canonical in core.

### Shared kernel

- Add `./primitives` with canonical time, ID, JSON, HTTP, logger and result contracts,
  system/crypto/console default adapters, and UTC time helpers. No runtime dependencies.
- Add root agent-tool catalog types, preserving delete as a distinct risk classification.
- Add `./text` with the unchanged bounded terminal sanitizer and its behavior tests.
- Expand telemetry redaction to the union of core, CLI and provider rules, with literal
  exact-secret masking and named extra patterns. Export the eleven diagnostics credential
  regexes unchanged. Broader opaque/short bearer/header/query rules can mask more input;
  union vectors and existing category tests document the behavior.
- Add UTF-8 `timingSafeTokenMatch` with a required injected native comparison port so the
  kernel stays universal. Both original native comparators have identical results.

### BREAKING — shared kernel

- Rename `./internal` to `./composition` without an alias. Authorized tool invocation and
  pack binding derivation keep their implementation and security boundary.
- Gated mutations now require `Clock.nowMs()` and `IdGenerator.newId()` from primitives,
  replacing the local `ClockPort.nowIso({})` and `IdGeneratorPort.newId({})`. Format clock
  samples with `nowIso({ clock })`; approval order, TTL and wire timestamps are unchanged.
- Origin diagnostics use `Pick<Logger, 'warn'>` rather than a duplicate logger interface.
  The alias name `OriginValidationLoggerPort` remains available with the shared shape.

- Add transport-neutral gated mutations with required token generation/TTL and async
  authorization, identity and token-store ports; preserve verified-plan handoff and
  single-use redemption, with atomic explicit expiry and duplicate-issuance rejection.
- Add domain-owned model-facing error allowlists, an instance-owned contribution
  registry, and bounded naming with required collision, suffix and message policies.
- Add generalized approval, disclosure, registry and naming contract tests plus a
  package-wide source-neutrality guard. Verification is deferred by owner directive;
  the four subpath manifest exports are listed in `extraction-w4a.md` for coordination.

### Extraction integration

- Publish `./gated-mutations`, `./model-facing-tool-errors`, `./contribution-registry`
  and `./naming`, with universal runtime metadata and matching root barrel exports.
  These entries implement the earlier manifest follow-ups in `extraction-w4a.md`;
  no runtime dependency or version change is required.
- BREAKING: Existing core APIs now accept a required-args object and a separate
  optional-args object. Tokens, bindings, registry lookups, pack callbacks/lifecycle,
  redaction, auth/origin helpers, ToolInputError and internal authorization changed
  shape with no compatibility adapters. Environment snapshots are explicit, origin
  logging uses a supplied port, and optional handler emitSurface moved to the second
  argument. Update consumers before adopting this release. Version unchanged.
- BREAKING: New extraction APIs follow the same convention: contribution
  `list({})`/`clear({})`, `new InMemoryTokenStore({})`/`count({})`, approval
  `computePlan({})`, `nowIso({})`, `newId({})` and `generateToken({})`, and marker-error
  constructors `new ErrorClass({ message }, { cause? })`. `ForbiddenError` additionally
  requires `reasonCode`; naming exhaustion callbacks receive `{ base, maxAttempts }`.
  `AuthorizeFn` moves optional `entityType`/`entityId` selectors to its second object.
- Add package-entry identity, manifest/runtime, approval-port, error-cause and
  convention contract tests. Extend the source-neutrality guard to the manifest.
  All verification remains not run (owner directive).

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
