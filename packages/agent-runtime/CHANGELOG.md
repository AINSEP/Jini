## 0.7.71

- Skip a damaged line in a Claude Code transcript when looking up the model of a saved session.

- Keep the saved model of a resumed session when `resumedModelWasDefault` is set and the only model list is the packaged one. That list does not show that the model is gone.

- Resume a session when the CLI lists no models, without switching its model.

  - Pass the `model` a session's launch returned as `resumedModelId`. `default` resumes on the CLI default, and any other id is kept.
  - With nothing saved, the model is read from the CLI's own record: Codex's thread index, or the `requestedModel` of a Claude Code transcript.
  - If neither names a model, the launch is refused with `ResumedModelUnknownError` and the code `AGENT_RESUMED_MODEL_UNKNOWN`. Before, the daemon reported `AGENT_MODEL_UNRESOLVED` for this. A host can start a new session with the chat history.

## 0.7.70

- Deliver the final stream result when a child exits without a trailing newline.

- Run evaluation flows with a host chat driver and a muted, version-checked Chromium instance. Close the browser after evidence collection or a failed setup.

- Record the native completion event and masked, shortened error text for each failed child thread in the existing tool trace. Trace destinations keep their configured error text policy.

- Allow new CLI runs with tool restrictions or an explicit effort to use the CLI default when discovery cannot identify it.

- Publish metadata-only Codex image completion events for exec and live runs.

- Let Claude choose its own effort when the launch specifies neither a model nor an effort.

- Preserve underlying read, parsing and validation failures without changing public messages. Reserve room for cause codes and locations when recording long stacks.

- Prefer live Bedrock and media provider model lists supplied by host clients. Identify offline choices explicitly and respect successful empty lists.

- Expose paged vendor model discovery with optional metadata from models.dev. Live CLI pickers use their last successful discovery or the CLI default, preserving saved selections. Chat lists leave out models that are not for chat even when a listing does not say what a model is, and `isOpenAiChatModelId` is exported for that test. Catalog models are listed newest first with `releasedAt`. The shared models.dev copy refreshes after an hour and keeps the last good copy if that fails. `getModelInfo` reports no effort levels for a model that only takes a thinking budget, except Google's.

- Preserve offline model choices, avoid eager platform command setup, and keep the bundled delete hook self-contained.

- The OpenCode delete approval plugin is staged as one self-contained file, so it loads when a host bundles this package or ships it inside an archive. No host setup is needed.

- A host can start OpenCode in a private config home with full access: `permissionMode: 'bypass'` with `openCodeIsolatedProviders`. A tool that is on runs, one switched off or named in `disallowedTools` is denied, and deletes still wait for the approval card.

- Seed private OpenCode runs with the model catalog used by the picker so newly listed models can launch.

- Use the selected OpenCode provider’s opted-in environment key for model validation and chat runs, including private configurations.

- Record ownership of temporary launch directories and remove abandoned directories at daemon startup when the process identity can be checked.

- Share process measurements and fallback reporting without loading host adapters or changing the process entry point.

- Offer an optional timing callback for model listing and connection probes. Emit only the operation, elapsed milliseconds and available HTTP status.

- Make key cards shorter and easier to use: the "Get a key" address is a real link to the page that makes the key, repeated CLI and provider rows are gone, and an empty status line no longer leaves a gap under the buttons. Card details accept `format: 'link'`, and provider keys accept `helpKind: 'docs'` when only documentation is known.

- Explain incomplete and empty API replies, preserve provider stream errors, and let Stop settle a turn while a tool is pending. Show Google and Ollama stream error details and preserve the output limit reported by Responses.

- Surface a quiet OpenCode stream error before the inactivity timeout.

- Keep reported currency and token totals through chat replay, reconcile session snapshots by unit, and count repeated result IDs once.

- Retain the session and redacted provider reason through OpenCode retries and distinguish disconnected streams.

- Add Responses provider tool turns and allow hosts to include a supported retired agent ID in their inventory. Export attachCliSession for replay and cleanup of terminal streams.

- A definition can set `keepsSavedModel` to keep a saved model id while offering no free-text entry. It is reported by detection, the inventory and the daemon's agent list, and replaces a check on one agent's id. `validateRuntimeSelection` takes an optional `savedModelId`. With a live list, a newly chosen id that is not on it is refused and the saved one stays valid; the CMS selection write passes it.

- The shared secret shape covers more `sk-` key types. A new root key file and its folder are flushed to disk. The history secret scan considers every path a file's contents had. OpenCode's personal tool approval applies alongside the person's existing permission rules. An MCP server passed to the agent harness can be marked `hostGated` when the host asks about its tools itself.

- Scope credential reads and child environments to the selected provider and report missing keys in strict mode.

- Apply shared redaction to the API key form's status text and to provider tool loop run events.

- Report fallback decisions through the error port and expose recorder connections, loss categories and the most recent successful write in readLosses. A burst of identical queued errors can share an occurrence count to leave room for distinct failures. For an isolated test server, verifyObservability from @jini-ai/core/errors/testing checks the saved evidence and recorder isolation.

## 0.7.68

- A person can save a key for any provider OpenCode supports (the models.dev catalog, shipped as a snapshot), including providers that need several values. New `@jini-ai/core/provider-keys` for provider pickers, `opencodeProviderKeyTables` in `@jini-ai/agent-runtime/provider-env` for a fresher catalog, and a `providerKeys` option on the native runtime.

- Tool schemas sent to a model provider now always have a plain object root, so a tool with `oneOf`, `anyOf`, `allOf`, `enum`, `const` or `not` at the top level no longer fails the whole request. New `@jini-ai/core/provider-tool-schema`.

## 0.7.66

- Agent harness turns can keep one engine session per chat, carry images and text files, take step and cost limits, send the agent's questions to the host, ask before tools delete, pay, or send or post to other people, take the host's system prompt, and set a reasoning effort. Stopping a turn or disposing the agent also ends an OpenCode server that is still starting, and `env` sets that process's environment. `listModels` and `getModelInfo` describe models before an agent exists. The BYOK turn accepts the new fields. `AskChoiceQuestion` now lives in `@jini-ai/core` and is still exported by `@jini-ai/mcp`. `@jini-ai/agent-runtime/harness-hooks` also exports `listProviderModels`.

- Agent definitions can declare `providerKeys`; OpenCode declares Google Gemini. A forwarded `GEMINI_API_KEY` is also passed to the OpenCode child as `GOOGLE_GENERATIVE_AI_API_KEY`, which it reads.

- `createProviderEnvResolver` and `createNativeAgentRuntime` take `savedKeys`, an asynchronous per-CLI source of keys a person saved, with `savedKeyPolicy` and `savedKeyTimeoutMs`. With it, results carry a per-agent `fingerprint` for live-session and model-probe keys.

## 0.7.65

- Attachment folders left in the temp directory by a killed process are now removed: at local daemon startup and before each staging. A folder is removed only when this module created it on this host, its owner process has exited, it belongs to the current user and it is at least a day old. Links are never followed. Folders created by earlier releases carry no owner and are left in place. New export: `sweepStaleCliAttachments`.

- Publish Claude and Codex live CLI fixtures for host integration tests, including the daemon's native delete approval requests and replies.

- Payment card numbers are now masked in recorded tool results, run failures, native tool events and saved tool history, while email addresses, phone numbers and ids stay readable. A card is also masked when its expiry date or security code follows it, and very long JSON results no longer overflow the card scan. New: `redactStandaloneCardNumbers` for this stricter card check (`redactCardNumbers` behaves as before), the `redactCards` redaction option, and `createHelperProcessSupervisor` to restart a helper process with backoff and a retry limit.

- Route native OpenCode shell and patch deletes in ACP sessions and standalone runs through the existing delete approval card. Other tool calls continue under OpenCode's configured permissions. Require the delete approval hook to be ready before a managed chat turn starts.

- Stop the child processes of a timed-out or cancelled metadata probe, including helpers started by probes that share the host's process group.

- Use call arguments and browser steps when evaluating tool approval cards.

## 0.7.64

- The delete approval card now also appears for cloud storage, container, cluster and database deletes, for `git reset --hard`, and for `git restore` when it changes files in the working tree. Dry runs and commands that delete nothing still run without a card, including `rsync --delete` with a dry-run flag.

- The MCP-only policy now also denies the native `ReadMcpResourceDirTool`, with and without subagents.

- Show recorded AI model turns and named tool steps in trace details. Compare total prompt input across agent runtimes using a cache-inclusive count. Expose recorded application versions for release comparison through the observability reader and HTTP API. Read stored machine load beside page views, persist run sampler processor readings, and sample the host’s live agent inventory when supplied.

## 0.7.63

- The delete approval card now appears only for shell commands that delete files or folders. Other commands, including ones that overwrite or move files, run without a card.

## 0.7.61

- An ACP session with no `permissionMode` now allows each tool request once, as the runtime definitions already treat an omitted mode. Pass `permissionMode: 'restricted'` to reject.

## 0.7.59

- Provider tool schemas: a type that contains itself through `allOf` no longer overflows the stack, and `allOf` members keep the fields behind `$ref` aliases, `$ref` siblings and shared properties.

- Report retry and background wait frames as assistant progress events.

## 0.7.58

- Supply the whole Agent permissions (Full CLI access) connection. `@jini-ai/agent-runtime/agent-permissions` holds the switches, their all-on default and the run options they mean, and `useAgentPermissions` in `@jini-ai/chat/react` connects a host's `load`/`save` store to the chat settings dialog. `createAgentPermissionApprovals` in `@jini-ai/mcp/federation/approvals` turns on both approval cards over a host's confirmation-card port: personal tools that spend, post, send or delete, and native deletes. A run can now carry its own approval cards (`approvals` on `AgentExecutor.run`), or say it is `'unattended'`: it then takes no live session for a card and does not get the person's own tools. The eight switch names are exported as `AGENT_PERMISSION_LABELS`.

- On Windows, a Claude Code install launched through a `.cmd` shim now gets a live session, so the delete approval card is shown instead of the run being refused. The shim quoting also keeps backslashes that come before a `"` or `%`.

- On Windows the Claude adapter now creates a private runtime temp directory under the user's profile, so the live session that shows the delete approval card can start.

- The composer keeps a saved model that was typed in by hand or saved as an alias: detection now states `supportsCustomModel` for every agent, and a saved alias resolves to its model. Model lists name two models that share a label by their ids as well.

- A slow or failed CLI `--help` check no longer marks flags as missing and blocks every reply. The flags stay unknown, the next run checks again (15 s limit), and the live session is still started with the delete approval card. A run is still refused when the card can not be wired and `allowDeleteWithoutApproval` is off, and the refusal now states the real cause.

- Gemini tool calls now get numbers back for numeric enums inside arrays, unions and references. The schema sent to Gemini also keeps `allOf` fields and resolves any local `$ref`.

- Retain masked native failure diagnostics, observed child-thread outcomes, and the reason a watchdog or host shutdown ended a run.

- Keep explicit provider token totals in saved replies and model traces. An ambiguous zero from a runtime that uses it for missing prices remains unknown.

- An agent that cannot receive images, including Antigravity, is now told that attached images were not delivered.

## 0.7.55

- Add targeted session deletion and evaluation helpers that capture streamed events and reset the shared profile between cases.

## 0.7.54

- A metadata probe that times out or is aborted now stops the helper processes it started, not only the CLI itself (POSIX).

## 0.7.53

- Run each Antigravity one-shot with its own embedded server: `--no-server` is passed when the installed `agy` lists it in `--help`. An older `agy` runs as before.

- Read a CLI's `--help` from stderr when its stdout is blank, so optional flags are detected for CLIs that print help there. A failed `--help` still leaves every optional flag off. This changes behaviour for OpenCode: current builds print help to stderr, so they now get `--auto` in the default permission mode and tool calls no longer stop for approval. `permissionMode: 'restricted'` is unchanged.

## 0.7.52

- Check the chosen agent before every other agent. `detectAgents` and `detectAgentsStream` accept `preferredAgentIds`, a launch gives its own agent the same priority, time spent waiting for a turn no longer counts against a probe's timeout, and a run no longer waits for a model catalog scan that another caller started when the CLI's own disk list can answer.

- Codex's offline fallback model list now includes GPT-6.3 Astra.

## 0.7.51

- When an agent cannot connect to an HTTP or SSE tool server, the reply now says which servers were left out. The chat also shows the existing notice for a tool server that did not load.

- Honor advertised MCP transports and continue with the session model when a legacy model selection is refused.

- Show unavailable tool server notices once per assistant session and server. If a server is admitted again, a later failure can show a new notice.

- Keep the original legacy model-selection error unless the agent explicitly refused the selected model.

- The long-chat notice and the context warning no longer read a reply's summed input count as the size of the chat. They use the last model call's size where the agent reports it (Claude, live Codex) and stay quiet where it does not. Token totals and costs are unchanged.

- Keep the main reply's context measurement separate from interleaved subagent calls so that large child contexts cannot trigger a long-chat notice for the parent.

- Stop and show the actual RPC failure when model selection fails for reasons such as signing in or an internal error. Continue with the current model only when the method is missing or a legacy agent refuses the requested model.

- A failed call's output is no longer saved or exported as its error message. Traces keep error text only when its source marks it as an error message. A tool result carries the new `errorMessage` field for that; without it a failed tool call keeps its class, stage, sizes, name and times but no text. For Gemini CLI tools only the file, search and shell error types carry their message; any other type carries only its type name. A run error whose message is a raw response body, reply text or process output is marked `messageIsOutput`, and that text is saved only under full capture. Error messages kept below full capture are at most 512 characters. A provider's own error message can still quote part of a prompt.

## 0.7.49

- Report the final usage snapshot once per provider request, including interrupted requests.

- Anthropic tool calls are now published only once the reply is known to be usable. A reply cut off at the output limit, or ended by an error, no longer leaves a `tool_use` event that never gets a result.

- Recognize exhausted usage allowances as rate limits and keep disk quota and context limit errors distinct.

- Expose reported base input and output token rates as optional model metadata when the CLI provides them. Unknown rates remain absent, and older CLIs can still list models without pricing.

- When the connection drops part-way through an Anthropic, Google, OpenAI or Azure reply, the turn now reports the error and ends with exactly one `end` event, after the usage seen so far, instead of rejecting with no `end`. A request the caller aborted still rejects. An OpenAI-compatible stream that ends with neither a finish reason nor `[DONE]` is reported as interrupted, not complete.

- Wait for the provider finish reason before displaying calls that may be cut off by the output limit.

- A Gemini reply that requests tools but ends without a finish reason, or with a reason other than STOP, no longer runs or publishes those tool calls. The turn reports an error instead.

- An Ollama reply that requests tools but whose stream ends before the `done: true` record no longer runs or publishes those tool calls. The turn reports an error instead.

- Report a truncated response with the exact terminal reason `output_limit`, show a notice in chat, and stop before executing any tools from the cut-off response. Consumers with an exhaustive list of reasons must handle `output_limit` as a finished turn with potentially partial content.

- Count streaming token usage once per model response, including responses that request tools.

## 0.7.48

- Show and keep an ACP agent's own file, shell, search and web tool calls in the chat transcript, with secrets redacted and output capped. Before, only artifact writes were recorded.

- Use the earlier ACP tool arguments when a permission request sends an empty placeholder, and withhold arguments when the frames disagree.

- Browser approvals check that the tab is still on the approved site before releasing waiting actions.

- Confirm the current browser site from the tab's tool result before reusing an approval, including after redirects and actions that can navigate. Treat scroll-to as a passive action.

- Chat settings can show "Use multiple agents", with an info tip, under "Agent behavior": pass `ChatSettingsDialog` the optional `multipleAgents` port (`ChatMultipleAgentsPort`). The host saves the value and applies it to a run with `resolveMultipleAgents({ on, supportsSubagents })`, which returns the run's `nativeCapabilities.subagents` value and the guidance text to add.

- A failed Claude result now reaches the host as an `error` event with the CLI's own text, so a spent plan limit no longer shows only as an exit code. When the CLI says when the limit resets, the run's error payload carries it as `resetsAtMs` (epoch milliseconds).

- `createCliProbeCache` returns a `fresh({})` method: it resolves with the result of a forced scan whose probe starts after the call, or rejects with that scan's error, in both `background` and `await` modes. Callers waiting for the same scan share it.

- Codex replies made of several messages no longer run together: each message starts a new paragraph, both around tool calls and in live chat sessions.

- Codex token usage now describes the reply it is attached to. A live chat reply counts all of its model calls, not only the last one, and also reports `lastCallInputTokens`, which the context-size notices use. A resumed one-shot Codex run can only report totals that include earlier replies; its `usage` event is marked `includesEarlierTurns`, the reply shows the figure labelled as such, and it is not added to other replies' counts.

- Delete approvals cover deletion only. Command requests for additional permissions require a host approval mechanism that can review them.

- Shell approvals recheck the original working directory path before releasing the command.

- `createRunLifecycle` takes an optional `readExactSecrets({ runId })`: the values it returns are masked in a run's failure text, `finish()` reason, stderr events and MCP bridge probe output on top of the built-in patterns. If it throws, the run goes on, the failure text is left out and `onInternalError` hears of it once per run. While it is set, the end of a stderr chunk that could be the start of a secret is logged with the next chunk or when the run ends. Where failure text is cut to length, the word the cut broke is now left out too (`[cut]` when nothing else remains), and text is redacted before the final cut. The run log's head and tail limit on agent stderr no longer cuts through a word either. `@jini-ai/core/redaction` exports the cuts as `keepTextStart`, `keepTextEnd` and `dropBrokenStart`.

- A request refused with a 403 is no longer reported as "Not logged in" and canceled because the same output mentions authentication. The reply is marked failed and shows the CLI's own line. An explicit sign-in message still counts as signed out.

- An OpenCode launch with a chosen model no longer waits for a new model list when the cached one has expired. The model is checked against the last good list while the refresh runs in the background; a model that list does not have still gets one current check before it is refused.

- Preserve ordinary sandboxed commands and edits allowed by the owner's launch policy when live delete approvals are enabled.

- Allow approved live delete requests carrying a suggested command rule without applying the rule.

- Show the shell's current folder and resolved targets on the delete card when the shell changed folders.

- Use the control request id for personal tool approvals when the hook omits the tool-use id.

- Ask before built-in browser actions when tool approval is enabled. Reading and navigation stay quiet. Site approvals last one turn, and uploads, scripts and shortcuts require a fresh answer.

- Hosts can supply a native delete approval port to review shell commands and file removals before execution. Directory grants expire with the turn, and external targets require review.

- Tool calls from OpenCode 2.x are recognized. Its `run --format json` frames name a call `id` and have no `callID`, so every tool call was dropped from the run. 1.x frames are read as before. The 2.x shapes were taken from upstream's source (v2.6.7); no real 2.x run was made.

- OpenCode's `configuredProviders` now includes providers that are absent from its settings files but appear in its live model list, such as one set up by an environment variable. They carry `source: 'cli'`. `ConfiguredModelProvider.source` is now `'config-file' | 'cli'`.

- Claude live chats can ask before the person's own MCP tools spend, post, send or delete: pass `personalToolApproval` to `createAgentExecutor`, and `approvedSchedule` on a scheduled run so calls approved with the schedule are not asked again. No answer refuses the call. Launches that can not ask report a `personal_tool_approval_unsupported` status. Without the option nothing changes.

- Codex live chat now puts the person's apps (connectors) and installed plugin MCP servers in front of the host's approval port too, not only the servers in `mcp_servers`. A configured per-app, per-account or per-tool reviewer is set back to the person. If a plugin's servers can not be listed, the session is not reported as approval-supported. A plugin that pre-approves one of its own tools in its own manifest is not asked about, because Codex does not report that setting.

- Codex live chats use the `personalToolApproval` port too, from Codex 0.167.0. Older or unreadable versions start as before and report `personal_tool_approval_unsupported`.

- When the host passes `personalToolApproval`, OpenCode runs now ask before the person's own MCP tools spend, post, send or delete. The runtime adds `ask` rules to `OPENCODE_CONFIG_CONTENT` without replacing existing configuration, and the daemon answers OpenCode's ACP permission requests from the port. No answer, a failing port or missing call arguments refuse the call. A run that falls back to `opencode run` can not ask: tools that need approval are refused, and the run reports `personal_tool_approval_refused`. Without the port nothing changes. Cursor and Antigravity are not supported.

- Ask separately about raw delete commands even after a directory has been approved for the turn.

- - `ChatPane` and `Composer` take `workingDirectoryIcon`, a Remix Icon name for the composer's
    working-directory button. The default is still `folder-line`.
  - `createMcpOnlyToolPolicy` takes `subagents: true`, which allows delegation and keeps every other native
    tool denied. The default is still off.
  - The external driver reads `toolId`, `tool_id` and `name` as the id for `describe_tool`, and
    `max_results` as the limit for `search_tools`, like the MCP tool server.

## 0.7.47

- An ACP agent failure now shows the reason the CLI gave, not only "Internal error".

- Antigravity: the offline model list now includes Gemini Neon, Carbon, Helium and Hydrogen, and XHigh is an effort level instead of a separate model.

- A failed CLI `--help` capability probe is no longer permanent. One slow or failed start turned the CLI's optional flags off until the process restarted. The run that hits the failure still runs without them; a later run probes again after a delay that doubles from 5 seconds to 10 minutes. A flag the CLI does not list stays cached as before. Each failed probe is now reported with the agent id, the reason (timeout, exit code or spawn error) and a redacted detail, through the optional `onCapabilityProbeFailure` of `createNativeAgentRuntime` / `createHostedAgentRuntime`. The server preset logs it as a warning.

- An unanswered delete approval card is now reported as `EXPIRED` ("The approval card expired before anyone answered. Ask again.") instead of `DENIED`. Nothing is deleted. Visible change: `DeleteApprovalError['code']` and delete outcomes can now carry `EXPIRED`. A port reports it with `expired: true` or `reason: 'expired'` on its decision.

- A delete approval can no longer allow the whole workspace for the rest of the turn. A directory grant naming the workspace root is ignored (the approved delete still runs, the next one asks again); grants on subfolders work as before.

- A failed OpenCode run now says why (usage limit, empty balance, sign-in) when OpenCode wrote the reason only to its own log.

- A pinned model or alias now launches unchanged when the CLI's live model list cannot be fetched, so the CLI decides whether to accept it instead of the run failing with `AGENT_MODEL_UNRESOLVED`.

- Model-list probes now stop the helper processes a CLI started, not only the CLI itself.

- Recognise "You've hit your limit", "hit your weekly limit" and similar wordings as a spent limit: they are now classified as `RATE_LIMITED`, and durable recovery does not retry them. Rate and request throttles stay retryable.

- Delete approval has an optional whole-call mode (`DeleteBinding.wholeCall`) for tools that must delete all their paths in one operation. After one approval every path is rechecked and the original call runs once, keeping the tool's own result and error text. The approval proposal lists each original call with its paths, and the executor is told the call is already approved (`deleteApproved`).

## 0.7.46

- The provider connection test and model discovery now use the same transport as the other provider requests: by default they connect to the address the base-URL check resolved. A supplied `fetchFn` or `requestInit.dispatcher` is used as before, and the connection test now refuses redirects on that path, as model discovery already did.

- A brief provider outage or rate limit is no longer reported as "Not logged in" because the same output mentions authentication, so the reply is retried. A real sign-in stop now also shows the CLI's own line.

## 0.7.45

- Report a lost Claude, Codex or OpenCode CLI session as `details.kind: 'resume_failed'` on the run error, the kind ACP agents already use. Agent definitions can classify it with `isLostSessionError`.

- Add Claude Opus 5.6 and Sonnet 5.6 to the offline Claude model list, defaulting both to medium effort.

## 0.7.44

- Keep Claude signed in and its saved sessions resumable when personal settings are off. App mode now relies on strict MCP configuration and `--setting-sources project,local` instead of a temporary `CLAUDE_CONFIG_DIR`, and warns when an older CLI lacks that flag. Claude's personal auto memory stays off in this mode.

- Codex resume now applies the launch's approval policy and sandbox. `LiveBinding.launch` carries the invocation arguments.

- Do not fail a Codex run on an `error` line that its turn survives. The error now ends the run only when the turn fails or the stream stops without completing. Otherwise its text is kept as a status event.

- Route diagnostics through the shared logger so the log-safety ratchet passes. The `routine-wake-reconcile-failed` log entry now reports the error's class and code instead of its message; the `onError` callback still receives the original error.

- `resolveNativeToolPolicy` accepts the `mcp-only-personal` preset (Claude and Codex): the operator's own MCP servers and settings, with shell, file write, web, subagents and workflows off.

- OpenCode runs use `--auto` on builds that list it instead of `--dangerously-skip-permissions`. Help-text probing now matches whole flags only.

- Provide app-scoped CLI configuration strategies and normalize Codex web searches and Cursor tool calls into observed tool events.

## 0.7.28

- Release 0.7.28. No functional change in this package; versions move together.

## 0.7.27

- Local owner chats now keep eligible Claude sessions between turns by default. AssistantHost supplies conversation identity and releases sessions on deletion or shutdown. Durable launch callbacks receive trusted chat identity. Kernel security mode `host` keeps process reuse enabled and locks the OS-account mailbox unless `security.singlePrincipal` is true. Only agents with a live adapter register for peer mail. Multi-principal services must set `liveChats.multiPrincipal: true` to disable reuse and the local mailbox before the first turn.

## 0.7.26

- Claude Code tool results now carry their images in `media` (`{type:'image', mimeType, data}`) instead of JSON-stringified into `content`, the same shape Codex results use. The text of the result stays in `content`.

## 0.7.25

- New subpath `@jini-ai/agent-runtime/stream-line-limit` exports `MAX_STREAM_LINE_CHARS`, the stream parsers' existing 8 MiB line cap, so a host can frame stdout to the same limit (the daemon's tests pin its own copy to it).
- Codex `item.updated` frames for MCP and shell calls are parsed instead of kept as raw lines. Codex MCP result images move to the `tool_result` event's `media` field, result text and arguments over 64 KiB are cut with a marker naming kept and total bytes, and a delegated result marker in a Codex result is passed on.

## 0.7.24

- The CLI inventory cache tracks each agent's own discovery state. A probe gets a progress port, `publish({ snapshot, pendingKeys })` serves settled agents mid-scan, and `isPending({ key })` reads one agent's state. `NativeAgentRuntime` exposes `detectAgentsStream`, which yields agents in completion order. A probe that never publishes keeps the scan-wide behaviour.

## 0.7.20

- Offer Low, Medium, High and XHigh in the reasoning picker for local CLI agents and always pass an explicit level; legacy saved values map to the preselected level.
- Support the `liveChats` executor option.

## 0.7.17

- Codex: `userSettings: false` no longer crashes codex-cli 0.175+ (which rejects `features.skills`). Skill overrides are now chosen by the detected CLI version on create and resume: `features.skills=false` below 0.80; that plus `skills.include_instructions=false` and `skills.bundled.enabled=false` for 0.80–0.174; only the two `skills.*` keys from 0.175 or for an unknown version. The staged CODEX_HOME also sets the legacy gate, so a pre-0.80 cold start still blocks skills.
- Known limitation: since codex-cli 0.80, `features.skills=false` was inert, so earlier `userSettings: false` Codex runs did NOT block skills. Codex 0.176 has no global skills off switch: these keys hide the automatic catalog and the bundled system skills, but an explicit mention can still load a skill from `~/.agents/skills`, a project's `.agents/skills` or `.codex/skills`, or an admin skills root.

## 0.7.16

- Tightens the Claude filesystem policy launch arguments; internal complexity refactors with no behavior change.

## 0.7.15

- Raises the default tool-turn cap from 8 to 100 in the anthropic, google, ollama and openai/azure chat loops.

## 0.7.14

- Add `filesystemAccess: 'restricted' | 'local-full'` to the run options (also on the daemon's executor input). Omitted or `'restricted'` is the strict policy hosted runs keep. `'local-full'` is for owner-only local chats: Claude Code reads and writes anywhere, the network is not filtered, local ports can bind, and `open` and `osascript` work. Credential stores (`LOCAL_FULL_SECRET_PATHS`) stay unreadable and unwritable, and the agent's own settings and MCP config stay unwritable.

## 0.7.13

- Claude Code runs when personal MCP is turned off. The Claude definition claims per-run MCP isolation (verified on CLI 2.1.341) instead of asking to turn personal MCP back on. Unset personal MCP still asks.

## 0.7.7

### Changes

- Add an optional app-owned Codex session store and keep explicitly allowed Claude personal MCP servers available on folder-limited runs without loading user settings or hooks.

## 0.7.6

### Changes

- Use safe diagnostics for provider probes and simplify runtime launch configuration and response parsing.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Move vendor configuration and staging behind runtime strategy ports, including Claude, Codex, and OpenCode adapters.
- Refuse inline Codex MCP configuration that breaks isolation and fit prompt variants at the actual command-line boundary.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2
- @jini-ai/integrations@0.7.2
- @jini-ai/oauth@0.7.2
- @jini-ai/platform@0.7.2
- @jini-ai/protocol@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1
  - @jini-ai/integrations@0.7.1
  - @jini-ai/oauth@0.7.1
  - @jini-ai/platform@0.7.1
  - @jini-ai/protocol@0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [ed7901c]
- Updated dependencies [8fe045b]
- Updated dependencies [c393010]
- Updated dependencies [46039c5]
- Updated dependencies [ce9e9dc]
- Updated dependencies [1838089]
- Updated dependencies [b2017d9]
- Updated dependencies [41ff2ff]
- Updated dependencies [63e11c5]
- Updated dependencies [a266ba8]
- Updated dependencies [27063ef]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [f1e5364]
- Updated dependencies [6ab1d81]
- Updated dependencies [50f6e4c]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/integrations@0.7.0
  - @jini-ai/core@0.7.0
  - @jini-ai/platform@0.7.0
  - @jini-ai/oauth@0.7.0
  - @jini-ai/protocol@0.7.0

## 0.6.23

- Security hardening.

## 0.6.22

- Antigravity moved to its own `defs/antigravity/` folder, with card order and streaming fixes. A runtime can ask for complete stdout lines to be sanitized before live delivery.

## 0.6.19

- Redact OAuth callback, token parsing and file-permission failure diagnostics.
- Codex names a Jini MCP call `mcp__jini__X`, as Claude Code does, so the chat folds it with the daemon bridge's `X` row and a direct call shows once, not twice.

## 0.6.17

### Patch Changes

- Version bump only.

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
- e46b6ec: The Langfuse AI-trace sink moved out of `@jini-ai/agent-runtime` into the `ai-trace-langfuse` provider plugin (contract `ai_trace`), which bundles the `langfuse` SDK. Removed: the `@jini-ai/agent-runtime/ai-trace/langfuse` subpath (`createLangfuseAiTraceSink`, `loadLangfuseAiTraceSink`, `toLangfuseCall`). The runtime core has no Langfuse reference; a core-wide boundary test refuses vendor SDK imports or dependencies in any other package.
- 63bacc5: OpenTelemetry and Sentry observability adapters moved out of `@jini-ai/diagnostics` into the `observability-opentelemetry` and `observability-sentry` provider plugins of `@jini-ai/provider-plugins`. Removed: the `@jini-ai/diagnostics/observability/opentelemetry` and `/observability/sentry` subpaths and every `@opentelemetry/*` / `@sentry/node` dev and optional peer dependency. The OTel plugin accepts any OTLP/HTTP endpoint plus generic request headers. Packages bundled into plugin artifacts now ship their LICENSE file.
- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [cbce255]
- Updated dependencies [6ecbdb2]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13
  - @jini-ai/protocol@0.6.13
  - @jini-ai/oauth@0.6.13

## 0.6.12

### Patch Changes

- @jini-ai/oauth@0.6.12
- @jini-ai/core@0.6.12
- @jini-ai/protocol@0.6.12

## 0.6.11

### Patch Changes

- Site agents are confined to the site folder: Claude file tools are bounded to the site root and private temp dir, and attachments are staged inside the site (`stageAttachmentClaim`).
- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11
  - @jini-ai/oauth@0.6.11
  - @jini-ai/protocol@0.6.11

## 0.6.10

### Patch Changes

- 3fe4d14: Parse optional delegated-result markers while preserving the CLI call id and original content for daemon validation.

  Require the co-released protocol package at runtime for its shared marker codec, replacing the optional protocol peer. The workspace dependency follows the protocol release version when Changesets versions the release set.

- aad3d2e: Add the optional `onUnexposedToolCall` refusal hook to `runProviderToolTurn` for all four
  provider protocols. Hosts can await audit writes and supply uniform refusal text without
  calling the normal tool executor. Results remain errors; omitted hooks and `undefined`
  replies preserve the existing refusal text and protocol formatting. Hook failures propagate
  without falling through to execution.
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

- e16a907: Add optional adapter-owned usageCostBasis metadata; Claude declares that its reported dollars are cumulative within a session.
- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [3fe4d14]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10
  - @jini-ai/protocol@0.6.10
  - @jini-ai/oauth@0.6.10

## 0.4.12 — 2026-10-22

- 2026-10-22: Probe-gated chromeIntegration build option, declarative supportsSubagents, network-capture and asset-harvest fixes, coverage.

## 0.4.11 — 2026-10-14

- Gemini: `applyGoogleUsage` adds `input_tokens` (`promptTokenCount`) and `output_tokens` (`candidatesTokenCount` + `thoughtsTokenCount`) next to the raw `usageMetadata` fields, so usage reducers show Gemini token counts (024fe7e8).
- Gemini: a first reply with no text and no tool calls (for example thinking consumed the whole `MAX_TOKENS` budget) now emits an error carrying the finish reason and ends with `error` instead of a blank successful `stop`. Partial text cut off by `MAX_TOKENS` and tool-only turns still succeed (a80066ae).

## 0.4.10 — 2026-10-13

- ACP `session/request_permission` no longer fails the run. Without an injected `onPermissionRequest`, the session answers by the new `AttachAcpSessionOptions.permissionMode`: `bypass` selects `allow_once`; otherwise `reject_once`, falling back to `reject_always` or `cancelled`. It never picks an "always" approval. A handler that throws, rejects, or selects an unoffered option cancels the request. Each request emits one `status` event (`label: 'acp_permission'`) with only the tool kind and decision. `choosePermissionOutcome({ options }, { permissionMode })` follows the same policy.

## 0.4.9 — 2026-10-13

- `@jini-ai/oauth` is a regular dependency, no longer an optional peer: the root imports it statically, so a consumer without its own copy (the first host's desktop 0.1.15) crashed at load with ERR_MODULE_NOT_FOUND.

## 0.4.8 — 2026-10-13

- The root import no longer needs the optional `@jini-ai/integrations` peer: the media-provider catalog loads lazily, only when a default provider URL is needed. A missing peer at that point throws an actionable error with the import failure as its `cause`; explicit `*_BASE_URL` env values never touch it.
- New `createElevenLabsVoiceClient({ http, clock }, { maxCacheEntries })`: voices listed through an injected `HttpClientPort`, expired entries swept, oldest evicted past the bound, `clearCache()`. `listElevenLabsVoiceOptions` stays as the compatibility wrapper over native fetch.

## 0.4.7 — 2026-10-13

- New `createNativeAgentRuntime({ env }, { state, acpModelProbe, codexDisablePlugins, piGracefulShutdownMs })`: one host-owned runtime state with detection, launch and definitions bound to it, environment policies resolved once, and `dispose({})` that drains in-flight discovery before clearing caches.
- ACP model probes can come from the host (`AgentRuntimeState.acpModelProbe`, `fetchModels(required, { acpModelProbe })`); `setAcpModelProbe` stays as the compatibility setter for unbound definitions.
- Codex `--disable plugins` and the pi RPC shutdown grace period are explicit (`RuntimeBuildOptions.codexDisablePlugins`, `PiRpcSessionOptions.gracefulShutdownMs`); `CODEX_DISABLE_PLUGINS` / `PI_GRACEFUL_SHUTDOWN_MS` are read at native composition instead of inside `buildArgs` / the session.

## 0.4.6 — 2026-10-13

- New `./model-discovery` subpath: the discovery policy with injected `deps` and `probes` (`createAgentModelDiscovery({ agentId, configuration, deps, probes })`, `modelDiscoveryForDef({ def, deps })`, `resolveModelForLaunch({ def, context, deps })`). It loads no child_process/fs or native adapters. The root keeps the published scalar signatures, wired to the native probes.
- Platform helpers come from the narrow platform subpaths; peer `@jini-ai/platform` floor is now `^0.5.5`.

## 0.4.3 — 2026-10-08

- Desktop 0.1.13 release fixes: see commits a2659d24 (admin), 5695a7c3 (chat, agent-runtime), 8ad4ac5c (devops).

## 0.4.2 — 2026-10-08

- Host clean-up release: code the first host moved into Jini, plus the Jini clean-up (see the commit log).

## 0.4.1 — 2026-10-06

- Tool turns accept message `images` (`{ mimeType, data }`) and deliver them to providers as image content.
- Runtime `@jini-ai/*` deps are `workspace:^` (pack as caret ranges).

# @jini-ai/agent-runtime

## 0.4.0 — 2026-10-02

### BREAKING

- Use isolated provider and cache subpaths, including ./providers/sse-decode for browsers; core clock/redaction and canonical platform address classifiers replace local contracts. Unloaded bundled skill/craft documents are archived outside the package.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## 0.7.19

- Support named Claude sessions and peer events between owner turns.

### Fixes

- Align parser parity and default-option fixtures with current argument objects and exact optional-property contracts. Preserve manifest fixture tuples and type Google continuation mocks with checked request bodies for strict indexed access.
- Omit the probe environment's absent proxy override so the existing system-proxy default remains active.

### BREAKING — canonical OAuth, redaction and network primitives

- Provider PKCE uses the main OAuth API, explicitly retaining 64-byte verifier entropy; normalized tokens are adapted to the existing persisted provider wire DTO. Main OAuth now guards/bounds fixed-issuer HTTP and returns typed errors; deriveCodeChallenge validates RFC verifiers.
- Remove runtime classifier/redactor exports and local implementations. Import hostname policies from `@jini-ai/platform/net` and `redactSecrets({ input }, { exactSecrets })` from core. Conservative masking keeps model/request identifiers and uses categorized markers; diagnostics never opt into opaque-run masking.
- Model catalog clocks use core `Clock.nowMs()`; ACP unknown-value records are named `UnknownRecord`, not JSON objects.
- Callback payload caches use the main bounded store while retaining exclusive TTL and unref timer behavior. Neutralize host-settings wording and host identity comments. Drop the conversion report from published files; the document remains for later relocation.

- Preserve host environment customization after CLI housekeeping; correct the hook documentation.
- Keep DNS resolver injection required and reject lookup failures or empty answers instead of allowing unpinned fallback.
- Validate model catalogue variants with an explicit `TypeError` before trimming.
- Tag ACP failures before resume acknowledgement with `error.details.kind: 'resume_failed'`, preserving original codes and nesting original details under `cause`.

- Add `./providers/tool-turn` with injected provider adapters, normalized tool results and termination reasons, and Gemini schema adaptation. Existing provider loops and exports are preserved.
- Add `./model-catalog/cache` for instance-owned live discovery, TTL success/failure caching, tenant-safe key tuples, and injected clock/merge ports. Share the single-flight loader with the existing AMR cache.
- Complete the runtime subpaths (`./providers/tool-turn`, `./model-catalog/cache`, and `./providers/sse-decode`) with runtime metadata, declaration mappings, root barrel exports for turns/cache, and API documentation. The cache and SSE decoder can be imported independently in universal runtimes; the provider adapters and root require Node.
- Delegate provider PKCE and pending authorization primitives to `@jini-ai/oauth`, retaining provider contracts and wire formats.
- **BREAKING:** Convert existing public runtime/provider helpers, session factories, cache constructors and methods, runtime-definition callbacks, custom DNS/HTTP/event ports, and stream-feed methods to `(requiredArgs, optionalArgs)` objects. Required inputs are in the first object; optional controls are in the second. Update hosts and port implementations together using `API-CONVERSION-w7.md`. Existing export names and package version are retained; no positional compatibility adapters are provided. React props and upstream standard-library callable contracts are unchanged.
- **BREAKING:** `AcpModelProbe.detectModels` now separates required `{ bin, args }` from optional probe controls, matching `detectAcpModels` and its `probeAcpModels` alias. Custom probes must read environment, timeout, client identity and default model from the second object.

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

- Updated dependencies
  - @jini-ai/platform@0.1.1
