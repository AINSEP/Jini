---
"@jini-ai/admin": patch
"@jini-ai/cms": patch
---

A routine reconnect of the settings change feed no longer re-reads every setting. The server now says whether it replays from the page's position, and gives a new page a position to resume from. With an older server, or when the position cannot be replayed, the page reloads as before.
