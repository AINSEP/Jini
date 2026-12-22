---
'@jini-ai/chat': minor
---

`chat.get_state` now returns a `revision`, and accepts `sinceRevision` with `waitMs` to return when the pane state changes instead of being polled. Calls without them behave as before.
