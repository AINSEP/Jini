# Calendar

Each in-memory instance of `createCalendarStore()` from `lib/store.mjs` represents
one workspace. For persistence, call `createSqliteCalendarStore({ db, workspaceId })`
from `lib/sqlite-store.mjs` with a synchronous SQLite connection and a nonblank
workspace ID. Workspaces can share the connection. Construction initializes
`agent_plugin_calendar_events` and `agent_plugin_calendar_migrations` in a savepoint.
The host closes the database.

Both stores provide three direct queries. Pass a half-open range with `start` and
`end` instants, an optional `timeZone` (UTC by default) and an optional `signal`.

- `store.listOccurrences(range)` returns `{ events, complete }` in start order,
  including moved dates and omitting cancellations. Use `listByRange` for series.
- `store.freeBusy(range)` returns `{ range, busy, free, complete }`.
- `store.findTime({ ...range, durationMinutes, limit })` returns
  `{ range, slots, complete }` with up to five options by default.

The stores use Temporal for local dates and repeating wall times. A missing
clock time is skipped and a repeated time occurs once at its earlier instant.
A skipped record or more than 1,000 occurrences of one series makes the result
incomplete. Free intervals and suggested slots are then empty. Query a shorter
range to retrieve the remaining dates of a dense series.

- `calendar_list_events` lists dated occurrences in a half-open range.
- `calendar_free_busy` returns merged busy intervals and verified free windows.
- `calendar_find_time` returns the earliest slots of the requested length within
  the range. Use the range to specify acceptable working hours.

Availability uses the workspace store and includes all-day events in the selected
time zone. The interval endpoints are UTC timestamps. When the store skips an unreadable
event or recurrence expansion hits its bound, `complete` is false and the tools
return no free windows or suggested slots.

## Removing a field

In `update`, `null` for `timeZone`, `location` or `notes` removes that field, and
`recurrence: null` stops the repetition. Removing the zone does not move the event,
because timed events are saved as instants. `create`, and a change to one date of a
series, refuse `null`. A field left out of an update stays as it was; `undefined` is
refused.

## Trash and import

Both stores keep a deleted event until it is purged. `delete` returns
`{ id, etag, deletedAt }`, and the `calendar.event.deleted` change carries the
same `etag`. Pass the id and etag to `restore` to bring the event back, or to
`purge` to remove it for good. `purge` refuses an event that is not deleted.
There is no assistant tool for either.

`importEvents({ events, signal })` saves events that keep their own `id`, `etag`
(a whole number as a string), `updatedAt` and, for a deleted event, `deletedAt`.
`createdAt` defaults to `updatedAt`. It returns
`{ imported, skipped, refused, reasons }`. An id already saved at the same etag
is skipped. At any other etag it is refused and the saved event is kept. A bad
entry is refused and the rest continue. Each event is written by one statement,
not the batch in one transaction, so an interrupted import can be run again. It
publishes no changes: refresh an open page afterwards.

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
   A list also returns `skipped`, the ids of saved events that could not be read.
   Deleting an event or a series also returns its `etag` and `deletedAt`.
   To expose display preferences, add a workspace-bound `sourcePreferences`
   to that same context. Its `get({signal})` returns an array of
   `{id, name, color?, visible}` including the `workspace` source.
   `setVisible({sourceId,visible,signal})` atomically updates one source in the
   host's preference store and returns the saved array, or `undefined` for an
   unknown source. Use the same store for the page's initial `hiddenSources`
   and persist changes reported via `onChange`. A host can relay a saved tool
   change to a mounted page with `setSourceVisible`. Unset sources are visible.
   Hosts with no preference store return `SOURCE_PREFERENCES_UNAVAILABLE` from
   these two tools.
   To let the assistant manage item kinds, bind workspace-owned
   `kindPreferences` on the same context. The `get({signal})` method returns
   `{id, name, color, visible}` records. The `setVisible({kindId,visible,signal})`
   method saves one kind atomically and returns the saved records, or
   `undefined` for an unknown kind. These methods back
   `calendar_get_kind_visibility` and `calendar_set_kind_visibility`.
2. Import `calendarSourceContribution` from `lib/event-source.mjs` and pass
   `{defineProviderContribution,store,onOmitted}` with the lifecycle owner and
   an optional safe diagnostic callback. Load that definition through the
   lifecycle and pass the result to `contributeProviders` for the workspace's
   calendar.event-source registry. The registry key is `workspace_calendar` because registry keys exclude hyphens. The source keeps id `workspace-calendar` and exposes id, list and get.
   Pass the workspace's `calendar.event-source` registry as `eventSourceRegistry`
   on the context given to `withWorkspace`. Each read uses its current registrations.
   Pass any additional host-owned sources as `eventSources` in the same context.
   Both use the `CalendarEventSourceV1` shape. List and get show these
   as read-only with labels and same-site page links. For a list-only provider,
   pass the original list range when looking up an event outside today. The
   calendar page uses the list tool's results alongside its existing host options.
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
   .mjs files and relative imports and re-exports to .js URLs. The returned html
   is the section wrapped in `<div data-jini-plugin="<pluginId>">`, and ui/calendar.css
   is served inside `@layer jini-plugin` and `@scope` to that wrapper.
4. Mount the returned html in the host DOM under the host CSP. Load ui/calendar.css
   and import ui/calendar.js. Set data-today, data-selected or data-view on the
   `.jini-calendar` section as needed.
   Call `mountCalendar({root,invoke},{timeZone,locale,weekStart})` with the section (not the
   wrapper) and an
   authorized bridge taking a local tool name and input. Await ready and call
   destroy on unmount. Set `weekStart` to an integer from Sunday (0) through
   Saturday (6) to override the first column in the week and month views. By
   default, the calendar uses the supplied locale or `navigator.language`. Where
   locale week data is unavailable, it uses Sunday for US locales and Monday
   elsewhere. Direct callers of `renderCalendarFragment` can pass the same
   `locale` and `weekStart` options; after inserting day or week markup, they call
   `placeTimeline(root)` from `ui/timeline.mjs` to position the timed events, which
   otherwise read as a list. Positions are set through the CSSOM, so a policy that
   refuses style attributes still works.
   To let the assistant drive the open calendar, supply `controlPage` in
   the workspace context from step 1. It receives `{command, signal}` from
   `calendar_control_page`. Route it through the host's authorized bridge to
   the intended calendar's `executePageCommand({command, signal})` and return
   its result. A host with the page in the same context can pass
   `controlPage: calendar.executePageCommand` directly. The command resolves
   true after drawing and false if the page is closed, the item is missing
   from the displayed range or the draw is superseded. Use the existing
   `onChange` callback to save display changes.
   To let the assistant read the open page through `calendar_get_page_state`,
   supply `readPageState({signal})` on the same workspace context. Return the
   latest drawn state reported by `onChange` for the authorized page, or
   `undefined` if that page is closed or has yet to draw.
   The page is in English or Spanish, following the language of `locale`, and
   times and list dates are written that language's way. Pass `messages` to
   replace any text, by the keys in `ui/copy.mjs`; keys that take a value (such
   as `more` or `legend`) are functions.
   The view picker shows the locale's words for day, week and month; set
   `viewLabels` to replace any name, including `list`. A month cell with more than
   two events offers the rest in the day view.
   Day and week views have an hour axis. A timed event starts at its start time
   and is as tall as it is long; one shorter than 15 minutes, including a host
   event without an end, is drawn 15 minutes tall. An event that continues past
   midnight is split at each day's edge. Times are wall-clock times in the
   calendar's zone, so on a day when clocks change the height follows the axis
   labels, not the elapsed time (an event that ends at or before its starting
   wall time, in the repeated hour, uses the elapsed time). Overlapping events sit
   side by side. Every day keeps a readable width and a day with overlaps gets
   wider; the grid scrolls sideways if needed. A red line (`--jini-danger`) marks the current time on today's column
   and moves every minute. Unless the host sets `data-today`, today's highlight
   moves at midnight too. A newly shown range opens an hour before now if it holds
   today, else at its first timed event, else at 08:00; the date and all-day events
   stay above the hours. In a week view 24rem wide or narrower there is no time
   scale: each day lists its events in time order, without the line.
   A dragged event moves by the days dragged and, on the hours, by the hours
   dragged, wherever it was picked up; it keeps its minutes.
   To show events the host owns (scheduled publications, say), pass
   `hostEvents(range)`, returning `{ id, title, start, end?, allDay? }` items (or
   a promise of them) for `range.start` to `range.end`, and `openHostEvent(id)`.
   They are drawn with a dashed outline and cannot be edited here. Opening one
   calls `openHostEvent`; an item with `details`, `note` or `actionLabel` shows
   them in the panel first, with a button for that call. An item with
   `movable: true` can be dragged when `moveHostEvent(id, { start })` is set: it
   stays in place until the returned promise settles. The calendar waits up to 10 seconds
   (`hostEventsTimeoutMs`) for `hostEvents` before it draws a range; call `refresh()` when the host's data changes.
   Choose this occurrence or the whole series
   before confirming a recurring edit or deletion.
   To drive the page, use what `mountCalendar` returns: `setView`, `goTo(date)`,
   `previous`, `next`, `today`, `select({ eventId })` or `select({ hostId })`,
   and `state()`. Each request resolves to true once drawn, and keeps a form
   somebody is filling in. `onChange` reports the view, date, visible range and
   selection; pass them back as `view`, `date` and `selection` to return to the
   same place. `attributes(part)` adds the host's own attributes to controls and
   cards.
   `sources` (`{ id, name, color? }`) adds a button per source to show or hide it;
   host items name theirs in `source`, and "workspace" is the calendar's own
   events. Save `hiddenSources` from `onChange` and pass it back, or call
   `setSourceVisible(id, visible)`.
   For a filter that spans sources, pass `kinds` with `{ id, name, color }`
   definitions. Set `kindId` on host items and use
   `classifyWorkspaceEvent(event)` to assign a kind to a workspace occurrence.
   Load `hiddenKinds` from the host preferences when mounting, and save
   changes reported in `onChange`. To apply an assistant's saved change to an
   open calendar, call `setKindVisible(id, visible)` and await its redraw.
   Events are added by clicking a date (a whole day) or a time (half an hour),
   or by dragging over several. A card is dragged to move it, or by its handle
   to change its end, in half hours; the new times are drawn while dragging. The
   end follows how far the handle is dragged: under a quarter hour (a day in the
   month view and for all-day events) changes nothing, and otherwise it takes the
   half hour nearest to the old end plus that distance. An open
   event also has buttons that move its end by half an hour (a day for an all-day
   event), for touch screens, where a drag scrolls. From the keyboard: arrows on a day's column,
   or Shift and arrows on a date, then Enter; Alt and arrows moves the focused
   event, with Shift its end.
5. Styling. Load `@jini-ai/ui/styles/plugin-layers.css` before any other stylesheet
   and put the host's bare element rules (`button { … }`, `input { … }`) in
   `@layer host-base { … }` so the calendar's own controls win over them. Unlayered
   host CSS beats every layer, including the calendar's. To restyle the calendar,
   set the `--jini-surface`, `--jini-text`, `--jini-text-muted`, `--jini-border`,
   `--jini-accent`, `--jini-on-accent` and `--jini-font-sans` tokens, or create
   `createPluginUiLookController({document})` from `@jini-ai/agent-plugins/plugin-ui`,
   call `applyTo(wrapper)` after mounting, and register host sheets with `addSheet`
   for the `match-host`, `own+overrides` or `custom` looks. `setLook` switches a
   mounted calendar without a reload; the `plugin_ui_set_look` host tool lets the
   agent do the same. The light-DOM mount above is the default and the only one
   this package provides. A host that needs a hard style boundary may opt into
   rendering the page in its own iframe instead; Shadow DOM is not used.

See [the calendar skill](skills/calendar/SKILL.md) for time and exception rules.

## Publishing events

The `events-calendar` template shows a fallback because template slots accept
scalars and cannot iterate over events. Static mode keeps the host marker's
fallback, so give it a clear message such as “No events have been published.”
The first-party display uses no scripts, cookies or tracking (`necessary`).

At publish time, select only public expanded occurrences. Import
`renderCalendarExportHtml` from `@jini-ai/agent-plugins/calendar/lib/export.mjs`
and pass `{ events, view, rangeStart, rangeEnd, timeZone, locale }`. Use an
exclusive instant range up to 50 days. For full weeks in the month grid, align
the first and exclusive last dates to the chosen first weekday in that zone.
Choose `month` or `list`. Omit locale for ISO dates. Replace the fallback with
the returned HTML and include `exports/events-calendar.css` in the published page.
Only dates, start times and titles are published.

The bundled manifest declares `ui/calendar.html` for the generic
`@jini-ai/http-kit/agent-plugin-pages` registrar. The default Calendar fragment
URL is `/api/agent-plugins/pages/calendar`.

## Optional remote calendar

The `remote-calendar` MCP server lists events, finds common free time, drafts an
event for review, and creates or edits the selected remote event. It uses the
provider's Calendar API v3. A host can continue using the workspace calendar
without connecting a provider.

Run the server with a host-controlled plug-in stdio caller. The host resolves an
OAuth access token with the provider's event and free/busy scopes from its
credential store and supplies it as `JINI_CALENDAR_ACCESS_TOKEN` via
`credentialEnv`. Drafting requires no token. For a create or update, the host
must first complete its native approval for the exact arguments, then issue a
scoped, single-use credential grant that also supplies
`JINI_CALENDAR_APPROVED_TOOL` set to the approved tool name. Scope that grant to
`jini/calendar`, the selected archive revision, `remote-calendar`, and the
approved tool. The server accepts no credentials or approval flags in tool
arguments. An update also requires the current ETag from a list result.

Hosts using the OAuth proxy protocol can start `calendar-oauth-proxy` through
the same stdio caller. `proxy_list` returns the schemas for
`calendar.listEvents`, `calendar.freeBusy`, `calendar.proposeEvent`,
`calendar.createEvent` and `calendar.updateEvent` under `value`.
`proxy_call` accepts the action name in `tool` and its inputs in `args`.
The host injects the connected access token into `credential` at dispatch.
Missing, malformed or rejected credentials return `signInRequired` for remote
operations. The host launches a single-use process for an approved write,
sets `JINI_CALENDAR_APPROVED_TOOL` to the exact dotted action name, and calls
it with the reviewed arguments. The proxy entry is reserved for the connected
host's OAuth flow.
