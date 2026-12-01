---
"@jini-ai/ui": minor
---

Retire unused resource-dashboard, project-locations and progress-card surfaces,
including the progress reference adapters. Remove the unused panel-kit bounded
poll and optimistic stored-value hooks, bulk privacy actions and redundant UUID
wrapper, and unused public type aliases. Keep SettingsSliceOptions for Tovu.

Query tools and FetchQueryProvider now use the dedicated @jini-ai/ui/fetch-query
entry; retire their panel-kit and inherited root aliases. Keep the canonical
provider and hooks unchanged. See development/cut-log/w2-154.md for the complete
retirement and restore ledger. Existing draft persistence, recovery and consent
controls retain their behavior.
