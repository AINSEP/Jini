# @jini-ai/chat/core

Chat installs `@jini-ai/agent-runtime` for durable-run recovery. For the opt-in `@jini-ai/chat/react`,
`/react/chat-pane`, `/react/conversation-chat-pane`, `/react/components/RoutedA2uiSurfaceCard`, or
`/react/embed` entries, run `npm install @jini-ai/ui react react-dom`. Core and storage adapters
do not install React or UI.

> This README currently documents only the `./core` subpath — chat-core's own content, moved here
> verbatim. `./react` (formerly `@jini-ai/ui`'s `./chat` export) is landing in the same 2026-08-03
> consolidation; this file will be extended to cover it once that move is complete rather than
> rewritten twice. See the archived provenance ledger for `./core`'s own provenance.

Framework-free chat vocabulary and pure parsers for a chat/artifact frontend: the message and
run-event types, the `ChatTransport` port a host implements to reach a real agent runtime, and a
set of pure functions — transcript projection, partial-JSON decoding, tool-event dedup, todo
parsing, question-form parsing, and streaming `<artifact>`-tag recovery. Zero React, zero DOM or
Node built-ins, and no dependency on any product package. `@jini-ai/chat`'s `./react` subpath
builds its React bindings on top of this layer; a non-React host can consume `./core` directly.

If your host still depends on `@jini-ai/chat-core` or `@jini-ai/chat-react`, replace the
split packages with `@jini-ai/chat`. Use `@jini-ai/chat/core` and `@jini-ai/chat/react`
for the corresponding imports, then regenerate the host lockfile. The legacy dependency
tree can still resolve Zod 3 through `@jini-ai/agentic`. Current Chat requires Zod
`^4.6.6`, which includes the fix for [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).

## Install

```sh
npm install @jini-ai/chat
```

```ts
import type { ChatMessage } from '@jini-ai/chat/core'; // or the bare '@jini-ai/chat' alias
```

Core needs no optional peers. `@jini-ai/agentic` is a regular dependency, pulled in for the
`CapabilityDef` vocabulary this package's `CHAT_CAPABILITIES` manifest is built from.

## What you get

- **Messages and run events** — `ChatMessage`, `ChatRole`, `ChatAttachment`, `AgentEvent` (the
  `status`/`text`/`thinking`/`tool_use`/`tool_result`/`usage`/`raw`/`ext` display-layer union) and
  its `ToolUseEvent`/`ToolResultEvent` narrowings, plus `ChatRunStatus`/`CHAT_RUN_STATUSES` and
  `isTerminalRunStatus`. Named `ChatRunStatus` rather than `RunStatus` (renamed 2026-07-29) because
  `@jini-ai/protocol` owns `RunStatus` for an unrelated, richer shape at the wire layer.
- **The `ChatTransport` port** — `ChatTransport`, `RunHandlers`, `StartRunInput`, `RunContext`,
  `FeedbackChange`, `OnFeedback`. The single seam a host implements once (SSE/fetch, WebSocket, a
  local daemon, an in-memory fake for tests) to start/reattach/stop a run and report feedback; pure
  types over `AbortSignal`, no transport implementation shipped here.
- **Tool-event handling** — `dedupeToolUsesById`, `deriveToolStatus`, `toRenderProps`, plus
  `ToolStatus`/`ToolRenderProps`.
- **Todos** — `TodoItem`/`TodoStatus`, `isTodoWriteToolName`, `parseTodoWriteInput`,
  `latestTodosFromEvents`, `unfinishedTodosFromEvents`, `latestTodoWriteInputFromMessages`
  (aliased as `latestTodoWriteInput`), `latestTodoWriteInputForPinnedCard`.
- **Question forms** — `QuestionForm`/`FormQuestion`/`FormOption`/`DirectionCard`/`QuestionType`,
  `splitOnQuestionForms`, `formatFormAnswers`, `formOptionValueForLabel`.
- **Transcript projection** — `buildTranscript`, `latestUserPromptFromHistory`,
  `sanitizePriorAssistantTurn`.
- **Artifact-markdown utilities** (`util/`) — the streaming `<artifact>`-tag parser
  (`ArtifactEvent`), post-stream stripping/summarization, pre-write HTML structural validation,
  recovery of an artifact a model emitted outside the `<artifact>` protocol, pointer-reply
  detection ("see design.html"), and the sidecar `ArtifactManifest` create/serialize/parse/infer
  helpers (`ArtifactKind`, `ArtifactRendererId`, `ArtifactExportKind`, `ArtifactStatus`).
- **Chat capability manifest** — `CHAT_CAPABILITIES`, the seven `chat.*` verbs that are a genuine
  chat-product surface (as opposed to the generic `page.*` vocabulary in `@jini-ai/agentic`), plus
  a `CapabilityDef` re-export from `@jini-ai/agentic` kept for an older compatibility shim.

## Usage

```ts
import {
  buildTranscript,
  dedupeToolUsesById,
  isTerminalRunStatus,
  type ChatMessage,
  type ChatTransport,
} from '@jini-ai/chat/core';

const history: ChatMessage[] = [
  { id: '1', role: 'user', content: 'summarize this repo' },
  { id: '2', role: 'assistant', content: '', runStatus: 'running', events: [] },
];

const transcript = buildTranscript({ history });

function onDone(finalEvents: ChatMessage['events'] = []) {
  const toolEvents = dedupeToolUsesById({ events: finalEvents });
  console.log(toolEvents.length, 'tool calls,', isTerminalRunStatus({ status: 'succeeded' }));
}

// Implement once per host — a fetch/SSE adapter, a WebSocket adapter, or a test fake.
declare const myTransport: ChatTransport;
```

### Optional opaque-token detection

`redactUserText` always masks recognizable credentials. Pass `safeIds` to also check opaque tokens
that are wrapped in punctuation or appear alone on a line. Entries may be exact strings or regular
expressions that match the whole token. They exempt only the optional check, not recognizable
credentials or `secretField: true`. Pass `safeIds: []` to opt in without exemptions.

```ts
import { redactUserText } from '@jini-ai/chat/core';

const result = redactUserText({ text: incomingText }, {
  safeIds: [currentRecordId, /^job_[A-Za-z0-9_-]+$/],
});
```

## What's swappable

`ChatTransport` is the whole point of this package's port: bind any implementation (SSE, fetch,
WebSocket, an in-memory fake) that satisfies its `startRun`/`reattachRun`/`fetchRunStatus`/
`stopRun`/`reportFeedback?` shape, and every consumer built on it (this package's own helpers,
`@jini-ai/chat-react`'s hooks) works unchanged. The parsers (`buildTranscript`, `splitOnQuestionForms`,
the artifact-markdown suite) are pure functions with no injected seam — they are fixed logic, not
configuration points.

## Runtime

`jini.runtime: "universal"` — no Node or browser-specific APIs.
ESM only — ships `"type": "module"` with no CommonJS `require` build.

## Provenance

See the archived provenance ledger for per-file provenance and scope decisions. Apache-2.0,
inherited from Open Design — see the repo `NOTICE`.

## Durable transcript store

`@jini-ai/chat/store` exports the async `ChatStore`, its immutable owner scope, pages,
optional search capability contract, and `ChatStoreError`. It loads without SQL, drivers,
Node builtins or React. The existing eight-method `ChatHistoryStore` remains available
from core; existing hosts and fakes need no paging methods.

SQL adapters are explicit Node entries: `store/sqlite`, `store/pglite`, `store/postgres`.
They borrow the host's already-opened, migrated `@jini-ai/db` kernel. They do not open,
close, migrate or configure it. PGlite accepts embedded and socket transports. PostgreSQL
requires the node-postgres transport. Each entry rejects mismatched transport/dialect.
Install db and Kysely for these entries, and inject your own selected driver into db.
Core supplies the shared `Clock` contract. Pass `{ clock }` as the second factory argument
(`clock.nowMs()`); omitting it keeps system wall time. All three SQL dialects share the
same object-method contract. `list()` is a zero-argument read. `pageConversations({},
{ limit, cursor })` keeps paging in the optional bag; maintenance uses
`sweepExpired({ now }, { limit })`. Existing hosts and fakes must update positional methods.
All database and React peers are optional; Kysely dev tests pin 0.29.6 and PGlite 0.5.8.

```ts
import { createSqliteChatStore } from '@jini-ai/chat/store/sqlite';
const store = createSqliteChatStore({ kernel, clock, scope: {
  scopeId: 'workspace', ownerKind: 'user', ownerId: 'account',
} }); // `clock` is a core Clock, e.g. createSystemClock() from @jini-ai/platform/system
const page = await store.pageConversations({}, { limit: 50 });
const conversation = await store.get({ id: 'conversation' });
await store.appendMessage({ conversationId: 'conversation', message });
await store.rename({ id: 'conversation', title: 'Title' }, { source: 'manual' });
```

The host authenticates and binds the scope; guest IDs must already be hashed. Every read
and mutation enforces all three scope fields, including paging. Missing and foreign IDs
have identical results. Duplicate creates throw a generic `conflict` without disclosing
ownership. Driver failures become `unavailable`, retaining the original cause.

Pages default to 50 and accept integer limits 1..200; invalid bounds and continuations
are structured errors. Conversation pages use `(updatedAt DESC, id ASC)`, message pages
`(position ASC, id ASC)`. ID ties use UTF-8 byte ordinal ordering (SQLite BINARY / PG C),
independent of locale. Opaque versioned cursors bind the owner, read kind and conversation;
validation happens before reading. Deleted anchors remain usable. Pages are live views:
activity can reorder conversations between calls, so a cursor does not promise a snapshot.
Each page selects at most limit+1 rows. Compatibility `list` and `messages` return all rows
and can cost O(N); new consumers should page.

Message upserts keep the original parent, position, role, agent identity and creation time.
They only persist existing ai_* columns; `resumable` and `lastRunEventId` remain absent.
Malformed optional JSON leaves text readable and the damaged value absent. History search
is supplied by the bounded history reader.

Appends join transactions on the exact injected kernel and acquire the conversation lock
before position allocation. A host ledger must share that kernel and take its run lock
before calling append; a second kernel for the same file cannot substitute for that context.

Separate privileged `createSqliteChatMaintenance` / PGlite / Postgres factories delete at
most 500 expired conversations per call (limits 1..500). The host schema supplies cascades;
SQLite borrowers must have foreign keys enabled. Stores never expose cross-owner maintenance.

SQLite retains `createChatHistoryStore({ db, scope, clock })` over db's memoized borrowed
kernel for downstream compatibility. Maintenance callers supply that kernel directly to
`createSqliteChatMaintenance({ kernel })`. Fixtures execute the shared `CHAT_HISTORY_DDL` themselves.

Postgres contract tests require `JINI_CHAT_TEST_POSTGRES_URL` naming a disposable
`jini_chat_test_*` database and fail if it is unavailable; use `pnpm run test:postgres`.
PGlite socket tests bind a local socket and must run on a host permitting that operation.

## Design decisions

- [Queued page actions are consumed before execution](docs/decisions/DR-001-single-shot-page-actions.md).
- [Streaming adapters close message boundaries on interruption](docs/decisions/DR-002-stream-interruption-boundaries.md).
- [Human surfaces survive reconnect with honest status](docs/decisions/DR-003-human-surface-rehydration.md).

## Kernel contracts

Run finalization receives `Clock` from `@jini-ai/core/primitives` and reads `nowMs()`;
`RunActivityClock` remains a separate activity value object. Public core/React helpers receive
required argument objects: e.g. `isTerminalRunStatus({ status })`,
`assistantContentFromEvents({ events })`, `useRunStream({ transport })`, and
`registerExtEventRenderer({ name, renderer }, { slotKey })`. A slot-key callback receives `{ data }`.
`interleaveMessageBlocks({ events, content, rows }, { slotOf })` retains its reconstruction checks.
The isolated `core/run-events`, `core/ag-ui`, `react/embed`,
`browser/session-store`, `browser/agent-inventory` (last-known agent list as a fail-soft placeholder) and `browser/frontend-session-bridge` subpaths are published. Page control uses the shared frontend bridge and page executor; the retired directive executor and cross-page action queue have been removed.
`FrontendSessionBridgeArgs` is exported from `react`; hosts pass baseUrl and openStream, optionally request or native fetch.
The SSE transport takes an injected decoder; browser hosts must supply a browser-safe module.

## React integration boundaries

Use `[data-jini-chat-header]` to find the header controls or scope selectors in the built-in pane and
admin dock. The dock keeps the controls mounted across conversation changes through a direct
`.jini-chat-pane__header` slot. Apply styles that need a layout box to the rendered header row
inside that slot. Custom headers can put `data-jini-chat-header` on their own root.

`ChatPane` accepts an optional `sendingLabel?: string` for host-localized startup feedback,
for example `<ChatPane transport={transport} sendingLabel="Connecting to the assistant…" />`.
The active, sending activity line displays it verbatim until run acceptance. Omitting the prop
restores the translated `Sending…` label; it has no effect once sending ends.

Model/provider selection belongs to the host-injected `ModelAgentPickerSlot`, because choosing
an LLM or agent is a provider concern rather than a chat-domain concern. The unused internal
picker was removed after a fresh caller check confirmed that only its own tests reached it.
It had already been removed from the public React barrel in August 2026; no public export changes.

The retired picker combined provider grouping, credential badges and a searchable trigger/popover
from earlier UI implementations. Its rules were independent of chat state and React; the hook
owned open/query state and outside-click/Escape subscriptions. Static host-supplied lists needed
no transport, while a host could inject a live-catalogue fetch. The popover rendered inline for
testability because chat had no positioning/collision primitive; hosts handled clipping with CSS.
Credential ordering preferred configured providers, preserving model order on ties. Unknown
providers received a fallback label rather than disappearing; unknown selected IDs remained custom
values, and auto-selection was opt-in. Search was omitted below eight options, blank search kept
all groups, and subtitles avoided repeating the provider label. Badge labels used host i18n;
the protocol catalogue type had a local alias to avoid an unrelated runtime model-type collision.

The unexported official MCP-UI proof of concept and its fixtures were also removed. It evaluated
the upstream resource builder and client through ESM: client 7.1.1's CommonJS entry failed in
the original experiment. Its pre-fetched HTML bypassed resource fetching; delivery still required
a sandbox proxy's readiness handshake. The jsdom probe checked iframe creation, sandboxing and
sizing rather than a live handshake, and jsdom dropped the client's `border: none` shorthand.
The distribution excludes both removed directories' compiled output, including stale files left
by a build over an existing `dist` directory.

## A2UI surface cards

Bind `surfaces.interactiveUi.DrawReportProvider` to `ChartDrawReportContext.Provider` from
`@jini-ai/ui/charts/react` so charts can say whether they drew or fell back to a table. Without it,
a surface with registry components sends no render receipt, and the agent is told the draw is
unconfirmed.

## MCP UI renderer

`McpUiSurfaceCard` delegates to `@jini-ai/ui/mcp-ui`, which uses `@mcp-ui/client` to render
resources in a sandboxed iframe. Chat declares `@mcp-ui/client@7.1.1` as an optional peer.

If your app installs `@mcp-ui/client`, add the override below to the root `package.json` and
reinstall to update your lockfile. Package managers apply overrides from the consuming root.

### pnpm

```json
{
  "pnpm": {
    "overrides": {
      "@mcp-ui/client>zod": "^4.6.6"
    }
  }
}
```

### npm

```json
{
  "overrides": {
    "@mcp-ui/client": {
      "zod": "^4.6.6"
    }
  }
}
```

The override moves the client's installed Zod dependency to the patched line for
[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5). The 7.1.1
client bundle also embeds Zod 4.3.5, below the advisory's fixed version. Updating that
copy requires an upstream rebuild.

## A2UI renderer integration

`A2uiSurfaceCard` composes the agentic interpreter with the shared core system clock and an
action-ID sequence. It preserves wall-clock timestamps and the existing
`a2ui-action-<sequence>-<base36 timestamp>` IDs. Catalog, registry and interpreter calls use
their required argument objects; React cleanup wraps the interpreter's object-argument
unsubscribe. Text values retain the catalog's validated wire shape through `DynamicValueSchema`.

Package typechecking includes `src/**/__tests__/**` so fixture API drift is reported alongside
production errors. Store contract fixtures use the typed chat store and storage kernel,
including fixture-owned host tables. Paging fixtures require a continuation before reusing it,
and stored message fixtures conform to the current event and attachment contracts. Development
declarations for jsdom and better-sqlite3 are provided by their `@types` dependencies.

## Browser fetch defaults

`createFrontendSessionBridge({ baseUrl, openStream, fetch?, request? }, options)`
uses native fetch by default, with a 15-second deadline. An explicit `request`
continues to take precedence. `createDaemonAttachmentUploader({ baseUrl, fetch? }, options)`
uses the same fetch for upload and partial-upload cleanup; omission uses
`globalThis.fetch`. Cleanup has its own 15-second abort deadline and does not
inherit the failed upload's cancellation. Upload quotas and its 30-second batch
deadline are unchanged. Browser timeout reasons remain native; platform is no
longer a dependency of this package.

## Optional chat settings presentation

React hosts can import `@jini-ai/chat/react/styles/chat-settings.css` for
`ChatSettingsDialog` and `ChatSettingsSegmented`. `ChatSettingsDialog` takes an optional
`historyCompaction: ChatHistoryCompactionPort` (`{ on, busy?, error?, onChange({ on }) }`) for the
host's `historyCompaction` setting. It shows a "Compact chat history" switch in the Agent behavior tab,
whose info tip carries `HISTORY_COMPACTION_INFO`; absent, no switch is shown. The stylesheet includes standalone
colors, controls, keyboard focus, and bounded scrolling. Bind its
`--jini-chat-settings-*` custom properties to the host theme when needed; no
reference or host stylesheet is required for the settings presentation.

A `displaySections` item with `role: 'menuitem'` is drawn as a button that runs `onSelect` (set
`hasPopup: 'dialog'` when it opens one), so a host needs no custom content for such a row. An item's
`handle` publishes its control to agents, and the dialog's `agentHandle` publishes the tabs.

### Host settings tabs

The built-in **Approval cards** tab uses the caller's user-scoped settings. Pass
`approvalCards={{ values, onChange }}` to `ChatSettingsDialog`. Persist each
`onChange({ key, value })` through the existing authenticated settings writer
at user scope and in `APPROVAL_CARDS_NAMESPACE` from `@jini-ai/core/settings`.
The shared settings bootstrap registers those keys. Bind each tool surface's
`readApprovalCards({ principalId })` to `readApprovalCardsSettings({ repo, scopeContext })`
with that same workspace and principal. Without `approvalCards` the tab is
hidden.

Pass `hostTabs` to `ChatSettingsDialog` to add tabs alongside Display and Agent permissions.
Each tab has a unique `id`, a display-ready `label`, and a list of `switches`. The IDs
`display`, `permissions`, and `behavior` are reserved. For example:

```tsx
const definition = {
  key: 'showSummaries',
  schema: { type: 'boolean' as const },
  defaultValue: true,
};

<ChatSettingsDialog
  {...dialogProps}
  hostTabs={[{
    id: 'summaries',
    label: 'Summaries',
    switches: [{
      key: definition.key,
      label: 'Show summaries',
      help: 'Adds a summary after replies.',
      defaultValue: definition.defaultValue,
      value: summaries.value,
      busy: summaries.saving,
      error: summaries.error,
      onChange: ({ value }) => summaries.save(value),
    }],
  }]}
/>;
```

Register the definition at host boot with `ensureSettingDefinitions` under a host-owned namespace.
Wire the switch and the app settings screen to the same observable settings source. In the
example, `summaries` is the host's binding to that registered key. Pass the current effective
value whenever available so changes made elsewhere also update the switch. An omitted value shows
the definition's default.

Install the settings value tools with the host's settings authorization so the assistant can
change the same value through `settings_set_value`. For a switch that changes a protection,
add its namespace and key to `extraConfirmationSettings` and connect `confirmWrite` to the host's
authenticated confirmation card. Protected tool writes require a human decision before saving.
Keep the setting key, scope, and default shared between the settings definition and both screens.

## Optional to-do card presentation

Import `@jini-ai/chat/react/styles/todo-card.css` to style `TodoCard`: the toggle, the list, status
marks and the done button. A long list scrolls inside the card; set `--jini-chat-todo-list-max-height` on
an ancestor to change where. Without the file, a collapsed card's list is hidden only by host CSS.

`defaultExpanded` sets whether a card starts open. A polite live region announces a change of the
current step, or that everything is done; `announceOnMount` also announces a plan that just arrived.
A card placed in `leadingAccessories` takes a full row of the chat pane's pinned zone, wraps its text
and scrolls its own list; chips beside it keep their look.

## Wiring

`AgentEvent` and `ToolResultMediaBlock` are declared in `@jini-ai/core/contracts/site/chat-core`;
`./core` imports them and keeps a deprecated type re-export until the next major. Hosts import them
from core.

### Chat principals (`@jini-ai/chat/store/runtime`)

`ChatPrincipal` (`AdminChatPrincipal | GuestChatPrincipal`), `ChatStoreFactory` and `hashSessionKey`
describe whose history a store holds. The host binds a
principal to `createChatHistoryStore`'s scope (`scopeId` = `workspaceId`, `ownerKind` = `kind`,
`ownerId` = `userId` or `hashSessionKey({ sessionKey })`), wraps it with `createRunGuardedChatStore`
and its own run-id policy and ledger, and hands routes only the resulting `ChatStoreFactory`.
The host supplies conversation expiry policy; the persisted expiry sweep remains independent.

### Chat maintenance and lazy run ledger (`@jini-ai/chat/store/runtime`)

`createChatMaintenanceForKernel({ kernel })` picks the SQLite/PGlite/Postgres expiry maintenance by
the borrowed chat kernel's transport; the host injects only its migrated chat `kernel` and hands
the result to `sweepExpiredChats`/`startChatExpirySweep` at composition time (never to a scoped
store). `createLazyChatRunLedger({ peek, open, ledgerFor })` serves a `ChatRunLedger` over a
database opened on first use: the host injects `open` (opens and memoizes its kernel), `peek`
(the kernel if already open) and `ledgerFor({ kernel })` (its own ledger, with any wrappers).
`hasActiveRuns` and `reconcileInterrupted` never open an unopened database.

**History compaction is on by default.** `createChatMaintenanceForKernel({ kernel }, {
historyCompaction })` takes `historyCompaction?: boolean`, default `true`. When on, the maintenance
carries `compactFinishedRuns`, and `startChatExpirySweep` runs it once per process start, after its
first expiry sweep. It rewrites each finished message's `events_json` (and, on hosts with durable
runs, each finished attempt's base copy) into the persisted form: repeated copies of screenshot
data in runtime log lines are dropped and very large tool inputs are shortened, each leaving a note
with the original size. Tool results and images stay whole. It never touches a queued or running
row, and every write requires the exact value it read, so a concurrent writer wins. Cost: one pass
reads each row longer than 4,096 characters once, one row at a time; `stop()` ends it between rows.
A failure goes to `onError` (default: a console warning naming the error class) and is retried on
the next hourly pass. Turning this off makes the app's memory and database grow substantially on
long, screenshot-heavy chats. New checkpoints are always written in the persisted form; the option
controls the pass over rows already stored. `HISTORY_COMPACTION_INFO` (exported from
`@jini-ai/chat/store/runtime`, `@jini-ai/chat/core` and `@jini-ai/chat/react`) is the user-facing
explanation to show beside a host's switch.

```ts
const maintenance = createChatMaintenanceForKernel({ kernel }, { historyCompaction: settings.compactHistory });
const stopSweep = startChatExpirySweep({ maintenance }, { onError: log.warn });
```

### Run checkpoints read only the new part (`@jini-ai/chat/store/runtime`)

`ChatRunLedger.checkpoint` never parses the saved `events_json` row. With a receipt
(`{ expected, previous, onPersisted }`), it appends or splices only the changed tail in SQL, under
the version, length, tail and content guards. The receipt it publishes always holds the events the
row now stores, saved-only tool barriers included, so the next checkpoint stays on the delta path.
Without a receipt, or when a guard fails, SQL lists the saved tool entries (SQLite `json_each`;
PostgreSQL 16+ `json_array_elements` behind `pg_input_is_valid`), and only the bodies of tool
entries the incoming events lack are read and parsed. An identical checkpoint is detected by SQL
length and then SQL equality, with no write. PostgreSQL 14 and 15 lack `pg_input_is_valid`, so
there the full path still reads the row once: a failed JSON cast would abort the transaction.

### Visitor transcript store (`@jini-ai/chat/browser/session-store`)

`createBrowserSessionStore({ storage, transcriptKey, maxMessages, maxBytes, validateMessage,
overCapReads?, onFailure? })` keeps one bounded per-tab transcript envelope. The host injects the
`storage` port (usually a `sessionStorage` wrapper, which may namespace keys), the key, both caps
and the message validator. Optional: `overCapReads: 'read'` keeps rehydrating an envelope stored
over the caps (default `'clear'` treats it as corrupt; writes are capped either way), and
`onFailure({ operation, error })` receives each swallowed `load` / `decode` / `serialize` / `save` /
`clear` failure (default: silent). A throw from `onFailure` escapes the call.

### Embed send bridge (`@jini-ai/chat/browser/embed-send-bridge`)

An embedding page can drive a mounted widget through `installEmbedSendBridge`. The host decides
`enabled` and names the events; ordinary visitors get no listener. The host injects `send` (the
mounted widget's own conversation owner — the bridge never opens a parallel transport),
`requestEventName` (the CustomEvent dispatched on the mount root with `{ text, done }`),
`readyMessageType` (posted to the parent frame once listening) and optionally `busyMessage`.
React widgets pass `agentControl: createEmbedSendAgentControl({ root, enabled, invocationId,
requestEventName, readyMessageType }, { capabilityId?, unmountedMessage? })` to `ChatPane`, which
relays each request through the existing `chat.send_message` capability.
`./core/durable-runs/run-finalizer` holds a host run finalizer's pure slices (checkpoint growth and
size rules, `reportSafely`, `releaseUnreadBody`, and the `RunTimerPort`/`RunLogPort` types). The host
injects its timer and log through those ports and keeps the ledger, daemon client and watch state.

### Desktop/site conversation actions (`@jini-ai/chat/react`)

`ConversationList` accepts optional `creationActions: ConversationCreationActions`:

```ts
import type { ConversationCreationActions } from '@jini-ai/chat/react';

declare const createDesktopChat: () => Promise<void>;
declare const chooseSiteAndCreateChat: () => Promise<void>;
declare const canCreateSiteChat: boolean;

const creationActions: ConversationCreationActions = {
  desktop: { onCreate: createDesktopChat },
  site: { onCreate: chooseSiteAndCreateChat, disabled: !canCreateSiteChat },
};
```

Providing both destinations replaces the legacy New button with plus/monitor and plus/globe
icon buttons, labelled and translated as "New desktop chat" and "New site chat". The existing
`createDisabled` gate disables both; a destination's `disabled` gates only that button. Omitting
`creationActions` retains the existing `onCreate` action. Failed creation reports through `report`
and never falls back to a different destination or inserts a temporary conversation row.

Hosts provide `kind: 'desktop' | 'site'` on list/search/create summaries. The list renders a
translated "Desktop chat" or "Site chat" ownership icon. Missing kind stays unclassified. Title
cleanup and sorting preserve kind; the assistant-chat hook retains it on creation and rename.
These labels describe transcript ownership, independently of available tools or the active site.
The host still owns durable storage, destination choice, row updates and selection after creation.

Admin hosts can pass the same actions in `DockHeader`'s `conversationTools.listProps.creationActions`
or bind `DockCleanupHeader`'s optional `creationActions` prop in their existing header wrapper.
The latter retains the shared cleanup controls. The admin dock's existing chat i18n adapter
translates all four labels in its 21 supported non-English locales. Button styling reuses
`jini-conv-new`; the ownership marker exposes `jini-conv-item-kind` for host styling.

## Turn readiness and completion

`useChatPane` exposes `readiness: { status, reason, selection }`; `ChatPane` and the hook
accept `onReadinessChange`. The selection contains the normalized model and reasoning effort.
Readiness becomes `resolving` during `discoveryPending` or when catalog/default-resolution
launch fingerprints disagree, and returns to `ready` when the active selection resolves.
The existing send blocker also gates queue flushes and Send now; transcript Retry uses the same
readiness gate. Legacy inventories without model metadata retain native runtime defaults.
Configured API mode retains its existing host-owned configuration check.

A transport can call `handlers.onTerminal?.({ runId, status, events, error? })` as soon as the
logical turn's outcome is saved, **before awaiting CLI disposal**. Status is `succeeded`, `failed`
or `canceled`; events are the full saved log. Include the accepted `runId` when `startRun` is
still pending, so acceptance can release the sending lock too. The receipt releases React and
vanilla composers and fences late callbacks. A pending Send now can proceed on this authoritative
receipt while its stop request finishes cleanup. Legacy `onDone` remains supported.
The durable subscription emits the receipt from the saved terminal row before closing its stream.
Process cleanup and its deadline remain the host's responsibility.

Retries keep the original `userMessageId` and attachments, with a fresh `attemptId` for each
explicit Retry. The conversation keeps the original opaque run context in memory. Hosts restoring
a transcript after reload can inject `resolveRetryContext({ userMessageId }, {})` into the pane or
conversation hook to resolve currently authorized attachment grants. This port replaces cached
context, including an undefined result after revocation. Context is never added to persisted
message rows; the host continues to enforce grant scope and expiry at admission.


## Default AG-UI transport

`@ag-ui/core` **1.0.4** is a regular dependency; hosts no longer install or enable an optional
peer. `createAssistantTransportClient({ ports }).createAssistantTransport({})` dispatches local
assistant turns through `ports.agUi` by default. Explicit BYOK execution still uses its configured
provider turn endpoint. Host routes, credentials, cancellation and durable run ownership remain
injected ports.

Build `ports.agUi` using `createAgUiRunClient` from `@jini-ai/chat/transports/ag-ui`:

```ts
const agUi = createAgUiRunClient({ ports: {
  endpoint: hostAgUiUrl,
  runIdPrefix: hostAgUiRunPrefix,
  customEventNames: hostCustomEventNames,
  mintId: hostMintId,
  fetch: authenticatedFetch,
} });
```

Omit `createAgent` to use the built-in fetch agent (POST JSON, same-origin credentials,
`Accept: text/event-stream`, official event validation). `fetch` defaults to native fetch;
provide it for authentication headers or custom HTTP policy. An injected `createAgent` takes
precedence. For durable chats also supply `durableLocalCli` so canonical acceptance, checkpoint
following and cancellation keep their existing ownership.

`ChatPane` can build the assistant transport from stable host ports:

```tsx
<ChatPane assistantTransportPorts={ports} assistantTransportOptions={options} />
```

Here `ports` is `AssistantTransportPorts`, including the `agUi` client above and the existing
run/BYOK/durable I/O ports; `options` is optional. Keep these objects stable between renders so
in-flight runs retain their client. `transport={customTransport}` remains an explicit override.
`useChatPaneTransportHook` injects the pane's transport hook for host composition and testing.

Serve the stream using the framework-neutral helpers implemented in `core/ag-ui`:

1. Parse and bound the request with `resolveAgUiRunInput` from
   `@jini-ai/chat/server/ag-ui/run-input`; the host authenticates and authorizes it.
2. Bind an official AG-UI SSE encoder and your response sink using `createAgUiSseWriter` from
   `@jini-ai/chat/server/ag-ui`. Set the HTTP content type to `writer.contentType`, disable
   response buffering as appropriate to your host, and forward `write({ chunk })` to the sink.
3. For text/tool delivery, call `createAgUiTextSegment` with the request's thread/run IDs,
   host ID generator, custom event names, copy and `writer.writeEvent`. Call `start({})`, then
   `text({ delta })` / `toolCall(...)` / `custom(...)`, then `finish({ outcome })`. Call
   `settle({})` on interruption; the host owns disconnects and response lifetime.
4. For full daemon event projection, use `createAgUiTranslationState`,
   `translateAgentEventToAgUi` and `closeAgUiRun` from `@jini-ai/chat/core/ag-ui` and write
   each projected frame through the writer. Emit run boundaries and close open messages before
   the terminal frame. Use `server/ag-ui/resume` for one-use confirmation resume rights.

Reference host: **the CMS host**,
`apps/website/src/server/runtime/composition/modules/assistant-ag-ui.ts`. Its composition shows
where HTTP, identity, daemon acceptance and response lifetime belong; those remain outside Jini.

The process-local admission guard in `src/server/turn-dedupe.ts` was extracted from
the CMS host's `visitor-turn-dedupe.ts`. Consumer provenance lives here so the reusable source
remains neutral; hosts still own validation and scope policy.

For one release, `{ transport: 'gen-ui' }` in `AssistantTransportOptions` explicitly selects the
**deprecated** legacy daemon stream. It remains available so hosts can migrate stream endpoints.
`getAgUiEnabled: () => false` also preserves the old host switch during that window; the explicit
`transport` option takes precedence. Remove the legacy option once your AG-UI endpoint is mounted.

`planMessageFork` prepares a transcript prefix through the selected message. Pass
`boundedScan: true` when message text loads on access, so no later message is read.
`useForkFromMessage` creates a conversation, saves its seed, and then selects it
through host ports. Supply `summarize` to use a host model. AssistantDock uses the
shared client's default fork handler when the host does not provide an override.

### Assistant reply redaction at storage

Pass an optional `redactAssistantReply: ({ text }) => string` to the owner-scoped chat
store factory and to `createChatRunLedger`. Hosts that instantiate `createDurableRunStore`
directly can pass the same option there. Use the same deterministic, idempotent policy at
each entry point. The policy receives complete reply text or thinking available at that
write, including checkpoints and recovered replies. It should handle sensitive prefixes
that may appear in unfinished checkpoints. When redacted event text changes length or
content, the saved copy groups that text at its first event so split values cannot survive
in separate events. Tool and card events retain their ordering. This option covers the
owner-scoped transcript and run projections. It leaves live streams, separate daemon logs,
legacy stores, and existing history outside a new write as they are. When omitted, assistant
reply persistence keeps its existing behavior.

### Browser queue storage

Use `createBrowserChatQueueStorage({ prefix })` with the chat pane's optional `queueStorage`.
The same prefix keeps the same queue when the host renders again. Hosts with several users
in one browser must choose a distinct prefix for each user.
