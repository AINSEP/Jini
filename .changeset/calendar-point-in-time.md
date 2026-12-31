---
"@jini-ai/agent-plugins": patch
---

The calendar event list no longer returns `end: undefined` or `timeZone: undefined` for an event with no duration, so hosts that check tool results as strict JSON accept the list.
