---
'@jini-ai/agent-plugins': patch
---

One saved calendar event that cannot be read no longer makes the whole date range fail to load. The list returns the other events and names the skipped ids, through the store's `report` and `onSkipped` callbacks and a `skipped` field in the list tool's result. Reading, changing or deleting the damaged event is still refused.
