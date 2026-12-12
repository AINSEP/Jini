# Local access

**Open** is the default. Local HTTP, MCP and WebSocket clients can connect without
a cookie or token. Any program or agent running on this computer can act as you.
This is intentional. Choose **Locked** when you want to restrict those clients.

**Locked** requires a credential for this launch. The shell receives a private
cookie automatically. An external MCP client needs the current token in its
`Authorization: Bearer <token>` header. Anyone with that credential can use it.
Locking does not disconnect existing WebSockets or protect against a compromised shell.

Both modes block requests from foreign web pages and reject DNS rebinding by
checking the local address and browser headers. A different port counts as a
different origin. JSON writes need an application/json content type. Uploads
still pass the same browser checks.

Ask the agent to check local access (`settings.local_access.get`) or to lock it
(`settings.local_access.set` with `{"mode":"locked"}`). The change takes effect
immediately. To reopen, request `{"mode":"open"}` and approve the card yourself.
Editing the settings file cannot confirm that change.

If an MCP client gets **401**, its token may be missing, incorrect or left over
from an earlier launch. Copy the current token from the shell location named in
the lock result (`tokenLocation`). Update the client's secure credential storage
and reconnect. Keep the token out of chat, plain-text files and agent environments.
