# Memory

Memory keeps private notes, preferences, locations, entities, procedures and chat summaries. The
plugin is enabled by default when the host installs it. It borrows a host-owned synchronous
SQLite connection with FTS5. Keep that database and its sidecars in private runtime data outside
app exports, publishing and project sync. Memory migrations use `mem_migrations` and keep the
host's SQLite schema version intact.

## Connect the host

Bind the enabled plugin's `createMemoryPlugin` from
`@jini-ai/agent-plugins/agent-memory/dist/recall.js` in application composition. Supply the host's
SQLite connection, its IANA time zone and the authenticated owner. The shared `openNodeSqlite`
from `@jini-ai/db/sqlite` and a `better-sqlite3` connection both satisfy the storage contract. Omit the binding when
the plugin is absent or disabled. Disabling it removes the runtime contributions and leaves the
data available if the plugin is re-enabled.

```ts
// Application composition obtains the factory from the enabled plugin.
const plugin = enabledMemory?.createMemoryPlugin({
  db, timeZone, ownerId, askOwner: showOwnerApprovalCard,
  chatsFor: owner => existingChatStoreFor(owner),
  toolSchema: name => existingToolCatalogEntry(name)?.inputSchema,
  onRecall: ({ matches, bytes }) => recordRecallCount({ matches, bytes }),
});
```

Chat code imports only the core type. Add the instruction lines to the trusted instructions and
the profile and recall blocks to the message's untrusted context before the model runs.

```ts
import type { MemoryHostBinding } from '@jini-ai/core/contracts/memory';

const memory: MemoryHostBinding | undefined = host.memory;
const instructions = memory?.instructions ?? '';
const profile = await memory?.store.profileForChat?.(userId);
const recalled = await memory?.recall(userMessage, userId, appId);
const lesson = await memory?.lessonForToolFailure(toolName, toolSchema, toolError);
```

Append a returned lesson as data to the failed tool result. The host can also append
`plugin.toolLessonsFor(toolName)` to tool discovery and call
`plugin.lessons.recordToolCorrection(toolName, toolSchema, previousError)` after a known
successful retry. The plugin keeps placeholder calls and aggregate lesson counts.

Register `plugin.registrations(appId)` with the host's existing tool executor for both CLI and
API-key models. In an app with tool search, keep the memory tools **always loaded** while the
plugin is enabled. Use the plugin's `AGENTS.md` lines through the exported `instructions` string.
The app supplies the user's identity on each call. Notes and procedures written by agent tools
are private by default. Set shared visibility explicitly for records intended for others in the app.

Bind `askOwner` to the existing authenticated approval-card transport. It receives the tool
execution context, card details and execution options. An explicit owner click returns
`{ confirmed: true, respondedBy: 'human' }`. The ordinary settings tool updates recall preferences.
Retention, pruning, caps and external sharing have a separate protected tool. Permanent deletion
uses its own approval card.

## Roll out a per-host database

Open a dedicated `memory.db` in each host's private app data and pass the connection to the existing
plugin. Close it after the host has drained memory requests and maintenance. A file-backed test
checks that notes and procedures survive reopening the database and stay out of another host's file.

Start with one host. Before rolling out to more hosts, confirm that a real note and procedure
survive an app restart, that both can be recalled through chat, and that an old note is available
after a repeatable import. Import first and compare counts and sampled records before routing
writes and recall to the new store. Check each host's tools, routes, background jobs and exports for
legacy readers. The legacy index and individual Markdown entries are still inputs to the shared
note store and importer. Inventory exact retirement candidates after the last reader is removed,
and request explicit owner approval before deleting any originals.

## Mount the page and schedule maintenance

Mount `MemoryRecordsPage` from `@jini-ai/agent-plugins/agent-memory/dist/react.js` with the host's
admin kit and authenticated API. Bind `list`, `listFields`, `read`, `save`, `delete` and
`restore` to the matching store operations with the caller's user and app IDs. Forward
`includeDeleted` to `read` and bind the save author on the server. Supply `lastTidyReport` from
`plugin.tidy.lastReport` to show the latest cleanup.

Schedule `plugin.scheduledTidy().run` through the host scheduler and read the current
`everyMs` when scheduling the next pass. Remove that schedule when the plugin is disabled.
The report includes expired and merged records and tables still above budget due to protected
content. Give the plugin an optional sharing outlet and run `plugin.share()` from host
composition when configured. Sharing starts off and is limited to placeholder-only lessons and
explicitly shared general procedures. The host can safely deduplicate procedures by ID and
lessons by tool, shape and problem.

When a chat summary is ready, call `plugin.chats?.saveSummary(chatId, summary, { userId, appId })`.
Call its `remove` method when the host deletes a conversation. The plugin checks the host chat
store for ownership and existence, indexes the short summary and keeps its chat ID as the pointer.
Use `sources` to register authorized host document or guide search. External sources extend
keyword search. Typed predicates and field sorting use the local record index.

## Typed fields and import

Fields use text, finite numbers, booleans, calendar dates, times of day, date-times, fixed
durations, or homogeneous lists. Supply numbers as JSON numbers and dates as `YYYY-MM-DD`.
Time uses `HH:MM` or `HH:MM:SS.mmm`. Date-times without an offset use the host's IANA zone,
with UTC as the fallback configuration. Use an explicit offset during repeated or skipped clock
times. Values compare by UTC instant and keep their offset for display. Calendar dates stay local
calendar dates. Durations use fixed ISO days, hours, minutes and seconds, such as `PT90M`.

A name has one type and unit throughout the store. Include the matching unit in numeric filters.
A supplied `fields` array replaces the record's field collection. `between` includes both
bounds. Lists sort lexicographically by their typed elements, with a shorter equal prefix first.
Missing values sort last and equal values have a consistent order.

Use `importMarkdownMemory` from `@jini-ai/agent-plugins/agent-memory/dist/import.js` with the store
and either `{ legacy: markdownNoteStore, dataDir }` or `{ folder }`. Repeat runs use paths
relative to the source. Set `sourceKey` to distinguish independent sources whose relative paths
overlap. A transaction applies the staged imports, with errors reported per file. Recognizable
flat metadata becomes typed fields and ambiguous values stay text. The originals stay in place.
