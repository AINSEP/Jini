---
"@jini-ai/admin": patch
---

`createServerReconnect` keeps probing after its timeout (every 5 seconds by default, `slowPollMs`) until the server answers, so the "unreachable" notice clears on an idle screen. Waiting requests still fail at the timeout. Pass the optional `onVisible` dependency to probe at once when the tab becomes visible again.
