# Local access

**Locked** is the default. Hosts that can start local agent processes must set
`localAgentsEnabled: true` on their owner API and upgrade admission policy. That
policy requires a credential even if a saved setting requests Open. Keep the
owner credential in the trusted host and supply agent children a complete scoped
environment. Use separate, least-privilege credentials for agent-facing routes.

Agent-free hosts can explicitly set `initialMode: 'open'` on the mode store for
compatibility, or pass `mode: 'open'` to the standalone policy.

**Locked** when you want to restrict those clients.

**Locked** requires a credential for this launch. The shell receives a private
cookie automatically. An external MCP client needs the current token in its
`Authorization: Bearer <token>` header. Anyone with that credential can use it.
Locking does not disconnect existing WebSockets or protect against a compromised shell.

Both modes block requests from foreign web pages and reject DNS rebinding by
checking the local address and browser headers. A different port counts as a
different origin. JSON writes need an application/json content type. Uploads
still pass the same browser checks.

By default, both modes refuse `Origin: null`. A host can opt in to trusted
opaque previews with `opaqueOrigin: 'bearer-only'`. These requests always
require `Authorization: Bearer <token>`, even in Open mode or with a shell
cookie. Any sandboxed page can have an opaque origin. Only share the launch
token with code you trust to use the local service.

## Where hosts should check local access

On protected API routes, call `decideLocalAccess` or mount the middleware
after explicit public routes and before body parsing and CORS. Keep public routes
narrow. A same-origin beacon that sends plain text to a protected JSON endpoint
gets HTTP 415 (`JSON_REQUIRED`). Use a dedicated handler for that beacon and
keep the handler's own origin, content and access checks. Classify uploads
from trusted route definitions.

Local access controls which clients can reach the service. It does not
authenticate a user. Check the user's session and permissions on every
protected route, including GET requests, in both Open and Locked modes.

## Changing modes

Ask the agent to check local access (`settings.local_access.get`) or to lock it
(`settings.local_access.set` with `{"mode":"locked"}`). The change takes effect
immediately. To reopen, request `{"mode":"open"}` and approve the card yourself.
Editing the settings file cannot confirm that change.

If an MCP client gets **401**, its token may be missing, incorrect or left over
from an earlier launch. Copy the current token from the shell location named in
the lock result (`tokenLocation`). Update the client's secure credential storage
and reconnect. Keep the token out of chat, plain-text files and agent environments.
