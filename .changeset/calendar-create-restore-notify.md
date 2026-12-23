---
'@jini-ai/agent-plugins': patch
---

Calendar stores now publish `calendar.event.changed` when an event is created or restored, so an open page and other subscribers see it without a manual refresh. A failing subscriber is reported and does not fail the save.
