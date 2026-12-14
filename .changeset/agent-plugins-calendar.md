---
"@jini-ai/agent-plugins": minor
"@jini-ai/plugin-catalog": minor
---

Add the shared agentic Calendar plugin: the `@jini-ai/agent-plugins/calendar` manifest and `@jini-ai/agent-plugins/calendar/*` plugin files (tools, in-memory and workspace-scoped SQLite stores, the `calendar.event-source` provider, the host-DOM UI and the skill), plus a `calendar` catalog entry. Hosts bind each workspace's tools with `withWorkspace({store,timeZone})` and own the route and extension key. Add the `@jini-ai/agent-plugins/html-fragment` subpath (`readAgentPluginHtmlFragment`, `readAgentPluginAsset`) for serving an active trusted plugin's inert HTML fragment and its declared assets. The lifecycle skill file reader now exports `readContained`.
