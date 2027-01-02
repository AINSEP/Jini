## 0.7.71

- Remove an unused second parameter from the widget picker, media and MCP server list components.

## 0.7.70

- Share control action classification while preserving browser and desktop approval decisions.

- The built-in row on the external MCP page is drawn like the server rows: it uses the class names the shared stylesheet styles, and its name and badge are spaced apart. A host rule written against the old unprefixed names needs the `jini-ui-` prefix.

- Pass optional host clientCapabilities through federation handshakes, including experimental entries. The default remains empty.

- Record helper exits with start and stop information. Apps can pass an observability port to runProgram or use startProcessTrace with an existing launcher. MCP sessions can read a fresh traceparent for each request. Trace reads and span exports include result and reasonCode while retaining existing outcome fields. AI traces identify recovered and terminal failures.

- Use TSX for admin examples, supply required panel and host options, and show typed callbacks for conversation references and tool confirmation.

- Let hosts select how changed hints, attachment transfers and unverified restores are handled. Block deletion in unverified undo batches.

- Preserve underlying read, parsing and validation failures without changing public messages. Reserve room for cause codes and locations when recording long stacks.

- Keep writes to the same item in order while independent calls continue during confirmation. Hosts can identify resources for opaque tool inputs with writeKeys.

- Isolate optional measurements from delivery, document usage filters and preserve spreadsheet values when recalculation fails.

- Share process measurements and fallback reporting without loading host adapters or changing the process entry point.

- Add optional process-local scoped MCP client keys with owner management and per-request authorization.

## 0.7.68

- The `federation/approvals` entry now also exports `defaultFederationMessages` and `writeShapedInputNames`.

- Hosts can add approval cards on the direct harness path with `approvalPolicy`, and `hostConfirmation` for federated tools now gets the control names behind element references. Defaults are unchanged.

## 0.7.66

- Agent harness turns can keep one engine session per chat, carry images and text files, take step and cost limits, send the agent's questions to the host, ask before tools delete, pay, or send or post to other people, take the host's system prompt, and set a reasoning effort. Stopping a turn or disposing the agent also ends an OpenCode server that is still starting, and `env` sets that process's environment. `listModels` and `getModelInfo` describe models before an agent exists. The BYOK turn accepts the new fields. `AskChoiceQuestion` now lives in `@jini-ai/core` and is still exported by `@jini-ai/mcp`. `@jini-ai/agent-runtime/harness-hooks` also exports `listProviderModels`.

- Approval cards follow one rule by name: deletes, payments, and anything sent or posted to other people.

  - No card for comment moderation, message labels and read marks, saving drafts, publishing the site's
    own content by tool name, or turning a renewal off.
  - Approving, unapproving, rejecting, resolving or moderating an email, message or DM still asks: it can
    release or answer a held message.
  - A browser button labelled "Publish page" or similar still asks, because the button can be on any site.
  - A host can pass `isKnownFreeCall` to drop the spend card for one call it has verified buys nothing.
  - `classifyToolCallApproval` accepts `knownFree` and `connectedTool`.

- Export `waitTool` (`wait_for`), and add the `includeWaitTool` option to `createCommandSurface` so a chat built on the command surface can wait for a background job. Off by default.

- Export `FEDERATED_TOOL_ID_PREFIX` from `@jini-ai/mcp/federated-tool-id`, which loads no Node module.

- `McpProtocolError` for a remote JSON-RPC error now carries `remoteCode` (the numeric code) and `remoteData` (with the connection's secrets removed). The message is unchanged.

## 0.7.65

- Preserve saved tool grants. Ask before sending subscription confirmations, managing member access, and deleting shared exports.

- Use call arguments and browser steps when evaluating tool approval cards.

## 0.7.64

- A tool list with every tool switched off stays off on a host that stores it as a JSON column. It is now saved as `[""]`; rows saved as `[ ]` still read as none.

## 0.7.63

- The Skills screen and the external tool server settings offer "Try again" after a failed read. The add-server form says when an ID cannot be used.

- A removed or replaced external MCP connection that fails to close now keeps the original error: `refreshFrozenFederationGrants` returns it in `closeFailures`, and the reload coordinator logs it.

- `installOwnedJsonAgent` and `applyJsonInstall` accept an optional `isOwnEntry` predicate, so a host can recognise connector entries it wrote itself.

## 0.7.62

- Approval card rows name arguments in words ("Reply to", "Draft › Body text") instead of raw keys. `approvalFieldLabel` and `approvalPathLabel` are exported from `@jini-ai/core`. A tool's schema titles still take precedence.

- Approval cards label arguments with the schema title or a readable name, never the raw argument name. Core adds `approvalArgumentLabel`.

- `external_mcp_save` accepts a changed URL while the access is `*`, and narrowing `allowedToolNames` narrows a saved write `*` with it. The tool also takes `sse` connections and treats them as hosted servers.

## 0.7.59

- Direct assistants to the run-local message tool and avoid repeated delegated calls when the tool is unavailable.

## 0.7.58

- Refresh IP address handling in the HTTP SDK dependency tree. Hosts with pinned resolutions should refresh their lockfile to pick up ip-address 10.7.4 or later in the 10.x line.

- Supply the whole Agent permissions (Full CLI access) connection. `@jini-ai/agent-runtime/agent-permissions` holds the switches, their all-on default and the run options they mean, and `useAgentPermissions` in `@jini-ai/chat/react` connects a host's `load`/`save` store to the chat settings dialog. `createAgentPermissionApprovals` in `@jini-ai/mcp/federation/approvals` turns on both approval cards over a host's confirmation-card port: personal tools that spend, post, send or delete, and native deletes. A run can now carry its own approval cards (`approvals` on `AgentExecutor.run`), or say it is `'unattended'`: it then takes no live session for a card and does not get the person's own tools. The eight switch names are exported as `AGENT_PERMISSION_LABELS`.

- Show the message and any carried error reference for a tool request refusal. The HTTP status and protocol code remain available in copied details.

- Allow a host catalog to surface searchable members whose calls use a registered parent command.

- Results that report a freshly connected tool server now say that tools not yet listed arrive with the next message, so the assistant does not reconnect to find them.

- A daemon refusal shown in its own words keeps its error reference.

- The command delete approval card masks its command, folder and reason rows the same way.

- A federated MCP result that carries an image now also delivers its text, structured data and remote error flag to delegated callers.

- Keep every sibling field of a tool result that already carries typed content.

- Refresh the HTTP framework and Node adapter in the SDK dependency tree. Hosts with pinned resolutions should refresh their lockfile to pick up Hono 4.13.26 or later in the 4.x line and `@hono/node-server` 1.19.18 or later in the 1.x line.

- A workspace can hold any number of external MCP servers by default. Hosts can set `maxServersPerWorkspace`.

- Leave the error reference out of a message when no incident was recorded, instead of quoting the all-zero placeholder.

- A host can set `federationRefresh` so the stdio tool bridge picks up federated tools its run may call after it started, and sends `tools/list_changed`. It is off by default.

- Agent instructions no longer forbid Bash, shell commands or scripts for attachments, saved tool results or waiting.

## 0.7.55

- Scope discovered page tools to the live attachment for the run. HTML-backed page reads point to the saved source reader, and unavailable tool results tell clients to discard the old ID and obtain a result from the current run.

## 0.7.54

- Switching an external MCP server on or off now changes only that setting on the stored row.

## 0.7.52

- A host can name its MCP tool server in a CLI settings file that other apps share (Antigravity). The new `mcpServerName` executor option sets the name the run's permission grant is written for, and `createInheritedMcpPreparation` takes the matching `serverName` option for the registration. Both default to `jini`, so nothing changes for a host that sets neither. `assertMcpServerName` is the shared check.

## 0.7.51

- `createErrorReporter` takes an optional `randomHex` source. It mints a separate reference for each failure when the ID port fails; core no longer reads the runtime's random source itself.

- A federated server that is removed or disabled after it failed to connect no longer keeps an entry in the admission or failure accounting. A changed server that cannot reconnect now shows only why it failed, not its earlier admission.

- A refused tool call now names its record ids in the error text too, so clients that show the model only the text still pass them on.

- Use the taxonomy permission outcome for merge planning, await Postgres pool shutdown, and describe cancelled MCP requests in plain language.

- Carry tool-vouched record identifiers in structured validation errors, with bounds and secret checks. Keep error messages subject to normal redaction.

- A version conflict that names record ids is reported as a conflict again, not a plain bad request, and the ids still reach the caller.

## 0.7.50

- A saved connector that is signed out keeps its sign-in button after a reload. Only a connector with a catalog name is looked up in the catalog; a connection id is never sent. To keep that name in the hosted store, add a nullable `catalog_listing_id` text column to the external MCP servers table and pass `keepsListingId: true`; without it, the button is built from the saved address.

- Editing a saved server's address or transport clears its catalog name, so sign-in uses the edited address. Editing only the label keeps the name.

- The roster change bus now passes `{ cause, timedOut }` to `createLoweringError`, so a host can log why lowering tool access failed and tell a deadline from a listener error. Factories that take no argument keep working.

## 0.7.49

- Return typed version conflicts to delegated tool callers with instructions to read the latest record before retrying.

- Show schema-validated input examples for federated tools when an example can be generated safely.

- Allow hosts to offer the existing write-access review card when a manually added connection refuses a write. The current call stays refused while a person reviews the grant.

- Limit saved result retention across runs owned by the same authenticated caller. Legacy integrations can supply a stable authenticated `resultOwner` to share the quota across a caller’s runs.

- Preserve the original listener failure as the cause of a roster access-lowering error.

- Saved connections show the chosen option's name instead of its stored code, a failed request to a hosted MCP server says so in plain words with the underlying cause, and the "not loaded" line reads correctly for one tool and no longer lists "*" as a tool.

- The "Add server" form no longer tells you to leave a field blank to keep a stored token or secret; only a saved connection does.

- Rank a tool’s authored search question ahead of results that match only parts of the request.

## 0.7.48

- Approval cards show related arguments alongside message fields, including file uploads and attachments.

- Keep withdrawn federated tools out of the tool list when an earlier description completes.

- Drain oversized uploads within a bounded budget so HTTP clients can read the configured refusal.

- **Breaking import move:** `openMailbox`, `createMailboxInbox`, `PeerMail`, `MailboxAddressState` and `MailboxInboxMessage` are no longer exported from `@jini-ai/mcp`. Import them from the daemon:

  ```ts
  import { openMailbox, createMailboxInbox, type PeerMail, type MailboxAddressState, type MailboxInboxMessage } from '@jini-ai/daemon/live-chat/node';
  ```

  `@jini-ai/daemon` is now an optional peer, so hosts that do not use the mailbox no longer need it. `jini-mcp mailbox` asks you to install it. `mailboxTools` stays on the root.

- Keep disconnect cancellation active throughout a body-limited Node HTTP call.

- Ask before built-in browser actions when tool approval is enabled. Reading and navigation stay quiet. Site approvals last one turn, and uploads, scripts and shortcuts require a fresh answer.

- Add an optional approval port for calls to the person's own MCP tools (`PersonalToolApprovalPort`, `askPersonalToolApproval`), a classifier for which calls spend, post, send or delete (`classifyPersonalToolCall`) and a gate that shows the federation approval card for them (`createPersonalToolApprovalGate`). Nothing calls the port yet, so behaviour is unchanged.

- Require approval every time a personal tool’s input is unreadable.

- The hosted connection gate accepts `scopeFor` and checks the call's plugin scope; the federation passes `run` and `principal` to `assertConnectionUsable`.

- - The confirmation card for a new external MCP connection shows the ID read-only; a changed ID was always refused.
  - `removeDirectoryTree` no longer blocks the event loop while it restores write permission on a large tree.

- Show full recipients and subjects with scrollable, expandable message text on approval cards. Keep the redacted input available for review.

- Run hosts can refresh admitted federated tools for connected clients after a roster change. The server updates discovery before sending the standard tool list change notification.

- Withdraw a federated tool from the current session when its validated contract changes. A fresh session advertises the updated contract.

- Withdraw removed tools from active clients even when refreshing the remaining tool descriptions fails.

## 0.7.47

- Tool descriptions tell the model that approval cards appear on their own, so it stops writing "if an approval card appears".

- External MCP servers: opening the add form moves focus into it and hides the second "Add server" button; Escape closes the form and keeps the draft; focus returns to the button on close.

- Removing or turning off an external MCP server now closes its connection on the next reload, which stops a local server program without restarting the app. Calls still waiting on that server fail right away, and adding or turning it back on connects again. `readFrozenFederationToolNames` returns `null` for a removed connection.

- Deleting an external MCP server no longer shows the restart notice when the server reports that no restart is needed.

- Shorter descriptions for `search_tools`, `describe_tool`, `execute_delegated_tool` and `execute_readonly_delegated_tool`, which are sent with every model request. The command surface's gateway input schemas also no longer carry a repeated example.

- A federated connection can set `toolListBudget` with `maxTools` and `maxBytes` to bound a paged `tools/list`. Without it the limits are unchanged: no tool count limit and 128 MiB.

- Editing a source keeps the editor open and shows the reason when the save is refused, and the fields follow the draft (choosing an HTTP transport for an MCP server now shows its URL). The source list's update call resolves whether the save was stored and why not; the item card accepts fieldSpecsForDraft, and a port reports a refused write with updateError on the item it resolves.

## 0.7.46

- A plugin tool called with a chat attachment ID that lacks its `attachment:` prefix now says so, instead of reporting the attachment as unavailable. The Spreadsheets tools and skill state the full form.

## 0.7.45

- Changing access for an external connection id that does not exist now says so and names the fields that create a connection.

## 0.7.44

- Say in `external_mcp_test_connection` that, without live probing, a passing result means only that the saved configuration resolves.

- Serve more than one MCP client from a `sessionMode` HTTP listener. A helper agent started by the main CLI now gets the run's tools instead of "Server already initialized". Only the main client receives the user's mid-run messages, and a run accepts up to 16 clients.

- Saving a new stdio MCP server without `enabled` now saves it turned off instead of always being refused, and the result says so.

- Fix `assertCommandSurface` in `@jini-ai/mcp/testing` failing against core 0.7.42 and later: input-recovery issues now carry `expectedType` and `receivedType`, and the fixture check compares only `kind` and `schema`.

- Enabling an agent plugin now works on a connection that grants every tool ("*"). Each plugin tool's "Use when" line comes from the plugin's own description. `toolPermission` is optional, deprecated and ignored.

- Restore everyday vocabulary on the tool definitions used at runtime.

- Remove the host command admission hook. Registered commands share search, describe and dispatch across callers. Authored unavailable reasons are status in discovery.

## 0.7.28

- Release 0.7.28. No functional change in this package; versions move together.

## 0.7.27

- Local owner chats now keep eligible Claude sessions between turns by default. AssistantHost supplies conversation identity and releases sessions on deletion or shutdown. Durable launch callbacks receive trusted chat identity. Kernel security mode `host` keeps process reuse enabled and locks the OS-account mailbox unless `security.singlePrincipal` is true. Only agents with a live adapter register for peer mail. Multi-principal services must set `liveChats.multiPrincipal: true` to disable reuse and the local mailbox before the first turn.
- Drop the `connection-tool-cap-reached` refusal copy now that admission no longer emits that reason.

## 0.7.24

- Federated MCP tool catalogs have no count caps, so a vendor with hundreds of tools keeps every allowlisted one. Removed from `@jini-ai/mcp/federation`: the `MAX_LIST_TOOLS_PAGES` export (no replacement; `tools/list` has no page-count limit), the `maxTools` field of `FederatedMcpConnectionConfig`, and `FEDERATED_CONNECTION_DEFAULTS.maxTools`. A host that sets `maxTools` in a connection config must delete it, because TypeScript now rejects the extra property. Remote tool descriptions are no longer clipped at 600 characters; they are still control-character-stripped and prefixed with their provenance. Admission no longer emits the `connection-tool-cap-reached` refusal reason.

  `tools/list` paging refuses a repeated `nextCursor` (`MCP_TOOLS_LIST_CURSOR_REPEATED`), and admission and the operator probe bound the whole drain by the connection's `connectTimeoutMs` (`MCP_TOOLS_LIST_TIMEOUT`), so a remote that hands out fresh cursors forever cannot hang boot. `McpProtocolError` gains an optional `code` carrying those two values.
- Catalog discovery answers are paged instead of cut to one huge text block: an oversized `search_tools` or `describe_tool` result goes through the saved-result pages (`read_tool_result`) in the standard command surface as well as the run tool host, so a very large input schema reaches the model whole, page by page. A catalog read too large for the page store is returned in full rather than refused with the generic saved-result error. Ordinary tool call results keep their existing limits.

## 0.7.22

- Fix the 0.7.20 regression that replaced a command's `unavailableReason` with the generic "This command is unavailable for this caller." text: admitted callers again get the specific reason from `describe_tool` and the delegated-tool refusals; callers that `admit` rejects still get the generic refusal.

## 0.7.20

- Add `createMailboxInbox`, the daemon side of the local peer mailbox for "Always on" chats, and validate mailbox rows harder.

## 0.7.19

- Expose per-host HTTP limits and rejection responses and align approval expiry handling.

- Let MCP HTTP hosts set the POST body limit with `maxRequestBodyBytes` and customize replies to oversized or malformed bodies with `rejectRequestBody`. The default limit is 1,000,000 bytes, and the SDK supplies the error replies when the hook is omitted.

- Rank default command search with separate authored keyword and usage-note weights, omit candidates for tokenless queries, and add `scoreCommandSearch` to `@jini-ai/mcp/testing`.

- Fix missing or invalid examples blocking callable tools, including federated MCP tools with required URLs, IDs, recipients, or amounts. Describe shows the schema and any short argument signature without inventing values. Valid input examples stay in discovery metadata, outside the `tools/list` schema. Invalid examples are omitted and logged to the host. `surface.listUnavailableTools()` only reports unavailable commands and rejected live revisions.
- If a command's input validator throws, the tool stays callable but each call fails safely without dispatching.

- Give `search_tools` short description previews so long tool descriptions do not crowd out a default results page. `describe_tool` still returns the full description.

- Carry trusted repair notes in process on a private symbol. As in 0.7.11, drop host result-level `_meta` from MCP envelopes. Host metadata in failed-batch evidence remains ordinary data and cannot supply repair notes.
- Page oversized results through the standard four-tool HTTP mount, with `read_tool_result` behind the read-only gateway and pages scoped to the authenticated caller and run. Always reserve that command ID and name it in rejected live revisions.
- Keep unavailable commands out of search and run host input normalization before command validation.
- Add a native Node HTTP adapter for the Fetch command handler. Pass its optional `reporter` to record failures without exposing private diagnostics.
- Bound saved pages to 32 scopes, 32 pages and 2 million characters per scope, and 8 million characters in total. If a page is unavailable, use a narrower read-only command without repeating a write.
- **Behavior change.** `toolsFor` pages oversized replies only with an explicit `resultScope`. Without one, replies stay inline. Bound `stdioFor` sessions still page.
- **Behavior change.** MCP writes trusted repairs to `_meta['jini/normalizationNotes']` and adds one `normalized:` text block at the render edge. `handleToolCall(..., { renderNotes: false })` keeps trusted notes on the symbol, which JSON drops. `executeTool` exposes them separately as `notes`.
- Tell models to use real tool names and widen a search before concluding a command is missing.

- Bind run-scoped browser bridge tools to the existing catalog, federation admission and delegated execution gateways.
- Bind staged catalog search and describe to a caller-scoped catalog and the host's execution instruction without publishing discovered tools.
- Preserve host operation IDs and completed, pending or denied receipts through the delegated gateway.

## 0.7.6

### Changes

- Add safer tool and transport failure handling across the server, CLI, and federated connections.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add external server connection forms, saved-server probes, and reusable tool registration services.
- Honor cancellation before connection probes, preserve empty stdio arguments on save, and redact server logs.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2
- @jini-ai/platform@0.7.2
- @jini-ai/protocol@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1
  - @jini-ai/platform@0.7.1
  - @jini-ai/protocol@0.7.1

## 0.7.0

### Minor Changes

- 27063ef: Add the node entry `@jini-ai/mcp/federation/hosted` with hosted MCP vocabulary constants, auth/status readers, admission revision/snapshot/tool-grant helpers, the canonical validation and unconfigured error classes, and `hostedMcpProjections`. `McpBearerTokenSupplier` is now re-exported from core under the same name.
- 0203256: Hosted MCP store, in-memory repository, vault envelope module and revocation decision now live in `@jini-ai/mcp/federation/hosted`. Hosts bind vault, error, metadata-parser, credential-policy and settings-link ports once (`HostedMcpStorePorts`); saved formats, AAD and seal counts are unchanged.
- 50f6e4c: Add `createHostedMcpConnectionGate` (+ `HostedMcpConnectionGatePorts`, `ExternalMcpConnectionGateDeps`) to `@jini-ai/mcp/federation/hosted`: the per-call liveness and revocation gate for hosted MCP connections, with reauth/revoked errors, recovery copy and operator log injected as ports.

### Patch Changes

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
  - @jini-ai/protocol@0.7.0

## 0.6.23

- Security hardening.

# @jini-ai/mcp

## 0.6.22

- Owner grant changes reuse the connection's original tool snapshot (`federation/frozen-grants`). Delegated tool input envelopes are decoded only where the tool's schema calls for it.

## 0.6.19

- Redact config/token parsing and federation bootstrap exception diagnostics.
- A top-level `integer` argument sent as a canonical integer string (`search_tools {max_results: "8"}`) is read as that integer instead of refused, so the agent does not lose a turn retrying.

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

## 0.6.15

### Patch Changes

- Export async WebCrypto `canonicalArgumentDigest` from `@jini-ai/core/records`, reusing
  `canonicalJson` for identical plugin and host SHA-256 hex digests. Canonical JSON now
  sorts keys recursively by Unicode code point and throws `CanonicalJsonError` for
  non-JSON values and cycles; undefined object properties remain omitted.

  MCP approval fingerprints reuse the core serializer. Existing ordinary JSON
  fingerprints retain their bytes; non-JSON schemas now fail instead of colliding
  with valid JSON, and astral object keys follow the shared code-point ordering.

## 0.6.13

### Patch Changes

- 7479159: Tighten diagnostic identifier exemptions and ignore ordinary header values shorter than eight characters during exact-secret masking (credential headers are masked at any length; exact secrets still match inside other text but never inside a credential label, URL scheme, secret-named query parameter or existing redaction marker, so they cannot split another credential's label). Keep null tool schemas informational. Preserve safe reader refusals for explicit plugin skill/file requests and use host-formatted plugin tool pointers for relevance, deferred instructions, and supporting files (optional for automatic use; omitted when the host supplies none).
- 0728914: Engine guard clean-up (`pnpm guard` 106 -> 0): layer, subpath-isolation and module-state findings fixed by moving
  shared contracts to their owners instead of reaching across domains. Additive public API: `@jini-ai/core/filesystem`
  (guarded-reader contracts), `useFetchQueryScope` from `@jini-ai/ui` fetch-query (per-provider query scope),
  `@jini-ai/chat/react` re-exports of the accepted-input, run-state and agent-plugin chat-state helpers. The Claude
  filesystem probe cache in `@jini-ai/agent-runtime` is instance-owned. No behaviour change intended; host-facing
  breaks are listed in `owner-store-to-server` and `guard-host-ports`.
- c14aeb4: Add opt-in byte caps and strict UTF-8 decoding to fetch-backed MCP HTTP exchanges. Guarded exchanges lazily use the optional platform peer (0.6.15 or later); default exchanges still work without platform installed.

  Add opt-in per-frame stdio byte limits, FIFO handler/write scheduling, and EOF draining to the existing MCP tool host, preserving current defaults and factory signatures.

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
- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11
  - @jini-ai/protocol@0.6.11

## 0.6.10

### Patch Changes

- 4f52784: Add a stable `./bin` export subpath resolving to the `jini-mcp` executable.

  The package declared a `bin` entry for `dist/bin/serve.js` but an `exports` map containing only
  `"."`, so a consumer that needed the executable's path in order to spawn it as a CLI-injected MCP
  server could not ask for one: `require.resolve('@jini-ai/mcp/dist/bin/serve.js')` fails with
  `ERR_PACKAGE_PATH_NOT_EXPORTED`. Consumers were resolving the root export and walking to a sibling
  path by hand, hardcoding this package's private build layout.

  `require.resolve('@jini-ai/mcp/bin')` now returns that path directly. The subpath deliberately
  declares only a `default` condition — it is meant to be resolved to a path and handed to `spawn`,
  not imported (`serve.ts` uses top-level await behind its `isMainModule` guard, so it is not
  `require()`-able). Purely additive: the `"."` export is unchanged.

- 8ff5653: Enforce a tool's declared `inputSchema` server-side before its handler runs.

  `createMcpToolServer` wires tools through the MCP SDK's low-level `Server.setRequestHandler`, not
  the schema-validating `McpServer.registerTool()` helper — the former never checked a real client's
  `tools/call` arguments against the tool's own declared `inputSchema`. A wire-level test (a real SDK
  `Client` and `Server` over `InMemoryTransport`, not the existing `FakeTransport` suite, which calls
  handlers directly either way and so cannot see this) proved schema-violating arguments — wrong
  type, an undeclared property under `additionalProperties: false` — reached every handler completely
  unvalidated.

  `handleToolCall` now validates `rawArgs` against `tool.inputSchema` via the MCP SDK's own
  `@modelcontextprotocol/sdk/validation/cfworker` provider (no `eval`/codegen, matching this package's
  Node CLI runtime) before invoking the handler, returning the same `{isError:true}` shape as an
  unknown-tool-name or thrown-error result rather than ever calling the handler with unvalidated
  input. Each tool's compiled validator is cached (`WeakMap` keyed by the `McpToolDef` instance, stable
  for a server's whole lifetime) since compiling one is real work the SDK's validator does not cache
  internally. Adds `@cfworker/json-schema` (already an optional peer of the installed SDK version) as
  a direct dependency.

- 3fe4d14: Add default-off delegated-result v1 text markers for generic, read-only and typed gateways. The stdio host can opt in with JINI_DELEGATED_RESULT_MARKERS=1.
- 9098d22: Describe site-guide discovery as an optional host capability in the generic MCP instructions.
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

## 0.4.4 — 2026-10-22

- 2026-10-22: Typed tools from the launched bridge, concrete describe schemas, list-changed, diagnostic error codes, coverage.

## 0.4.2

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.4.1).

## 0.4.1 — 2026-10-06

- The delegated tool gateways send input `{}` when the model omits it or sends `null`, so a no-input call no longer fails before a retry.
- Internal `@jini-ai/*` runtime dependencies are caret ranges (`workspace:^`) instead of exact pins.

## 0.4.0 — 2026-10-02

### BREAKING

- OAuth implementations and the CLI sanitizer dependency were retired; core text and platform filesystem/network entries are canonical. Approval fingerprint domains, wire codes and messages are host-supplied; approval tenancy is optional scope.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## Unreleased

- Enforce fresh consent for destructive federated calls across both remembered scopes. Destructive
  cards offer no remember buttons, matching chat grants cannot bypass them, and forged remember
  choices are not saved. Keep ordinary, non-destructive remembered approvals and fingerprint bytes.

- Repair package compilation against strict optional properties and current object-call contracts,
  including the test fixtures. Omit absent HTTP signals and approval/revocation scopes; unscoped
  memory approval records omit `scope`. Preserve supplied values, assertions and security guards.

- Use core/primitives path containment after host path resolution. Legal managed directory names beginning with `..` are now accepted; traversal and sibling-prefix escapes remain refused.

- **BREAKING:** Federation prose uses required host messages (`defaultFederationMessages` is
  neutral English); fingerprint domains and error namespaces are required wire arguments.
  Missing confirmation channels derive `${errorCode}_NO_CONFIRMATION_CHANNEL`. Opaque optional
  scope replaces workspace-shaped repository/roster/webhook inputs; approval-duration fields stay.
- **BREAKING:** Bootstrap/reload use core Logger and approval/token clocks use core Clock.nowMs().
  The private secret writer is removed; stores use platform's async atomic writer at 0600 with
  owner-only verification, file/directory fsync and parent creation. Directory-sync errors can
  follow successful replacement. Default info logs use console.info with `agent-daemon` prefix.
- Remove the CLI runtime dependency, including executable URL resolution. Sanitization imports
  core/text; loopback checks use platform/net. Fingerprint and key byte compatibility are pinned
  in tests. The stdio stderr scrubber retains its lowercase marker/minimum length contract.

- Align trust comments with protected-action-only confirmation and preserve the distinct HTTP 401
  and 403 outcomes. Count UTF-8 result/response bytes, cap aggregate serialized images, bound shutdown
  DELETE and all stdio connection phases, pin install data roots, redact diagnostic URLs and use
  declared run statuses. Regression tests are written, not run (owner directive).

- Isolate HTTP 401 challenge-hook failures through the injected logger and bound observer waits by
  the existing request timeout and caller cancellation. Preserve typed authentication failures for
  auth-revocation handlers; hooks may consume the request signal through optional second arguments.
  Regression tests are written and not run (owner directive).

- Finish pass: reconcile `./federation`, `./federation/approvals`, `./federation/stdio`,
  `./federation/testing`, and `./tools/ask-choice` with their entry metadata, source barrels,
  injected ports, and generalized characterization suites. Add declarations/import conditions
  to the existing `./bin` executable entry. The core dependency is declared; lockfile refresh
  remains with the coordinator. Tests, typechecks, build, and packing are not run (owner directive).
- BREAKING: effectful lifecycle methods (`run`, `close`, `reload`, `noteActivity`, `dispose`),
  preset reset, and empty memory-store construction take an empty required object. SDK callbacks
  and zero-argument getters retain their ABI. Question-shape errors take `{ message }, { cause? }`;
  their messages and error classification are preserved. No exports are renamed in this pass.
  Correlation-id generators and idle/request-work callbacks receive an empty object; clocks,
  URL/connection resolvers, list getters, and native scheduler/SDK callbacks keep their ABI.
- Security defaults: reject explicitly invalid transport/auth modes instead of inferring a policy.
  Incomplete configured stdio toolchains now refuse launch; hosts can explicitly opt into
  `allowIdentityFallback: true` with a warning. Unconfigured ordinary launches remain identity
  launches. Protocol bytes, approval fingerprints, timeouts, environment inheritance, and version
  remain unchanged. New regression tests describe these changes and await execution.

- Add `./tools/ask-choice`: a product-neutral human-question tool factory with injected
  policy, presentation, result copy, exchange storage, and pending-question storage.
  Includes an optional clock/ID-injected single-use answer-ticket adapter, generalized
  characterization tests, and a package source neutrality guard. Existing exports and
  the package version are unchanged. Verification deferred by owner directive.

- Add `./federation`, `./federation/stdio`, `./federation/testing`, and
  `./federation/approvals`, completing the new subpaths alongside `./tools/ask-choice`.
  Federation injects client identity, permission, session, credential, resolver, human
  confirmation, approval storage, and current-roster ports. Preserve the approval fingerprint
  format and pinned vector. Declare the core dependency and per-entry runtimes.
- BREAKING: public helpers and factories take required objects and optional settings objects.
  Tool handlers take `{ args, ctx }`, resource readers take `{ ctx }`, and ask-choice handlers
  take `{ ctx }`. Daemon GET/POST helpers and error constructors use named objects.
  Server/transport, federation callback, channel, and resolver ports use named objects;
  cancellation and HTTP body options are second objects. Config/token stores inject filesystem
  and clock ports. `requireString({ value, name })` returns the string; `isAgentSlug(args)`
  narrows `args.value`; `serve({}, deps)` uses `{ text }`/`{ code }` error/exit ports.
  Persisted data and MCP wire formats remain unchanged.
- BREAKING: retire the duplicated MCP OAuth implementation and its root exports. Use the
  independent OAuth package through host credential ports; MCP does not import that engine.
  The root API test now asserts the retired exports remain absent.
- Complete root type exports and reconcile core registry calls, delegated gateway construction,
  daemon proxy callers, test fixtures, and package-wide source neutrality checks. No version bump.
  Verification is not run (owner directive).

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
  - @jini-ai/cli@0.1.2
  - @jini-ai/platform@0.1.2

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
  - @jini-ai/platform@0.1.1
  - @jini-ai/cli@0.1.1
