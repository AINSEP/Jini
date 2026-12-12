# Calendar

Each in-memory instance of `createCalendarStore()` from `lib/store.mjs` represents
one workspace. For persistence, call `createSqliteCalendarStore({ db, workspaceId })`
from `lib/sqlite-store.mjs` with a synchronous SQLite connection and a nonblank
workspace ID. Workspaces can share the connection. Construction initializes
`agent_plugin_calendar_events` and `agent_plugin_calendar_migrations` in a savepoint.
The host closes the database.

## Host integration

1. Use the lifecycle executable contribution loader with
   `defineAgentPluginToolContribution({filename:'jini-agent-tools.json'})`.
   Before syncing the workspace projection, map **only** the loaded Calendar
   entries to `{...item, module:item.module.withWorkspace({store,timeZone})}`.
   Retain this binding while the same module and workspace remain active.
   No shared default store exists. Direct invocations may instead provide
   `capabilities.calendar` with the same fields. Keep normal permission and
   confirmation checks. Successful reads return `{events}` or `{event}`,
   writes return `{event}` or `{deleted:true}`, and refusals return `{error}`.
2. Import `calendarSourceContribution` from `lib/event-source.mjs` and pass
   `{defineProviderContribution,store,onOmitted}` with the lifecycle owner and
   an optional safe diagnostic callback. Load that definition through the
   lifecycle and pass the result to `contributeProviders` for the workspace's
   calendar.event-source registry. The registry key is `workspace_calendar` because registry keys exclude hyphens. The source keeps id `workspace-calendar` and exposes only id and list.
3. The host owns the route, navigation and any host-specific extension key.
   Mount the entry `ui/calendar.html`. Its `data-assets` lists the required assets.
   Obtain the active, bundled verdict with
   `findTrustedPluginPackages` using `requireActive:true` and the manifest
   filename. Pass its original trusted object as plugin to
   `readAgentPluginHtmlFragment({plugin,entryPath:'ui/calendar.html'})` from
   `@jini-ai/agent-plugins/html-fragment`. Under the host’s CSP, serve only the
   declared asset paths returned by the fragment reader. Call
   `readAgentPluginAsset({plugin,assetPath})` with the same verdict object used
   to read the fragment. If the host obtains a new verdict, read the fragment
   again on that object before serving any assets, even if the digest is unchanged.
   Send the returned contentType, headers and body without credentials or cookies. The reader maps declared
   .mjs files and relative imports and re-exports to .js URLs.
4. Mount the inert section in the host DOM under the host CSP. Load ui/calendar.css
   and import ui/calendar.js. Set data-today, data-selected or data-view as needed.
   Call `mountCalendar({root,invoke},{timeZone,locale})` with the section and an
   authorized bridge taking a local tool name and input. Await ready and call
   destroy on unmount. Choose this occurrence or the whole series
   before confirming a recurring edit or deletion.

See [the calendar skill](skills/calendar/SKILL.md) for time and exception rules.

## Publishing events

The `events-calendar` template shows a fallback because template slots accept
scalars and cannot iterate over events. Static mode keeps the host marker's
fallback, so give it a clear message such as “No events have been published.”
The first-party display uses no scripts, cookies or tracking (`necessary`).

At publish time, select only public expanded occurrences. Import
`renderCalendarExportHtml` from `@jini-ai/agent-plugins/calendar/lib/export.mjs`
and pass `{ events, view, rangeStart, rangeEnd, timeZone, locale }`. Use an
exclusive instant range up to 50 days, starting on Monday for a full month grid.
Choose `month` or `list`. Omit locale for ISO dates. Replace the fallback with
the returned HTML and include `exports/events-calendar.css` in the published page.
Only dates, start times and titles are published.
