---
'@jini-ai/connectors': patch
---

Connectors page: the heading (`showTitle`) and settings link (`showSettingsLink`) are optional. A failed
connect, disconnect or toggle shows the typed error text and code next to what was clicked. Saved servers
match their cards by endpoint as well as by listing id, and connecting an already-saved endpoint reuses that
connection. `readCuratedConfig` reports bad curated rows (`curatedProblems`) without hiding good ones, and a
catalog failure no longer hides curated or folder entries. The list is re-read when the window is focused or
becomes visible, without overlapping requests.
