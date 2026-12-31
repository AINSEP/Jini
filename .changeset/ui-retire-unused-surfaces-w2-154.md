---
"@jini-ai/ui": minor
---

Retire unused resource-dashboard, project-locations and progress-card surfaces,
including the progress reference adapters. Remove the unused panel-kit bounded
poll and optimistic stored-value hooks, bulk privacy actions and redundant UUID
wrapper, and unused public type aliases. Keep SettingsSliceOptions for the CMS host.

Query tools and FetchQueryProvider now use the dedicated @jini-ai/ui/fetch-query
entry; retire their panel-kit and inherited root aliases. Keep the canonical
provider and hooks unchanged. Existing draft persistence, recovery and consent
controls retain their behavior.
