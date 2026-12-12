# Calendar plugin

## Action needed

- Review the new `calendar` catalog entry (publisher identity `jini/calendar`) when selecting bundled plugins. The new package subpaths are `@jini-ai/agent-plugins/html-fragment`, `@jini-ai/agent-plugins/calendar` (the manifest) and `@jini-ai/agent-plugins/calendar/*` (plugin files). The lifecycle skill file reader now exports `readContained`.
- Bind each workspace’s tools with `withWorkspace({store,timeZone})`. Register `calendarSourceContribution` under `workspace_calendar`. The bound zone determines where all-day dates sort among timed events.
- Add your own route and extension key. Read `ui/calendar.html` with the active trusted verdict and serve only its declared assets under your CSP using that same verdict object. A new verdict must read the fragment again before it can serve assets.
- If using SQLite, allow `createSqliteCalendarStore` to create `agent_plugin_calendar_events` and `agent_plugin_calendar_migrations` in the host database. Supply a workspace ID and keep connection ownership in the host.
