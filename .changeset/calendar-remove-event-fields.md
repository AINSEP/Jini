---
'@jini-ai/agent-plugins': patch
---

Calendar events: `null` for `timeZone`, `location` or `notes` in an update (store or `calendar_update_event`) removes that field, as `recurrence: null` already does. Removing the zone does not move the event.
