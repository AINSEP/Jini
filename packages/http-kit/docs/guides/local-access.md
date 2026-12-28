# Local access

**Locked** is the default. Hosts that can start local agent processes must set
`localAgentsEnabled: true` on their owner API and upgrade admission policy. That
policy requires a credential even if a saved setting requests Open. Keep the
owner credential in the trusted host and supply agent children a complete scoped
environment. Use separate, least-privilege credentials for agent-facing routes.

Agent-free hosts can explicitly set `initialMode: 'open'` on the mode store for
compatibility, or pass `mode: 'open'` to the standalone policy.

Every user account on the computer can reach Open mode and public pages. Use
Locked mode and leave public pages disabled on a shared computer.

Requests without a credential, including Open mode, public pages and opaque
assets, require a direct loopback connection. Keep the listener bound to loopback.
If you call `decideLocalAccess` directly, pass the kernel-reported socket address
as `peerAddress`. A missing or non-loopback peer, or any `Forwarded`,
`X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Real-IP` or
`Via` header, requires signing in or using the current launch token.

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

## Stricter host policies

The Express middleware, raw Node listener and upgrade guard use the same local
access policy. Keep admission ahead of body parsers and routing. Each option
below is independent and defaults to the existing behavior.

If `admitOpaqueAsset`, `credentialForRequest` or `isUpload` throws, the request
is refused with HTTP 500 (`CALLBACK_FAILED`). The response leaves out the
exception. The server log names the callback and the exception class.
`onLauncherRequest` only observes an admitted request: if it throws, the log
records it the same way and the request continues.

- `admitOpaqueAsset` receives the router-relative `path`, `fetchSite`, `fetchDest`
  and `fetchMode` for an eligible `Origin: null` GET without an Authorization
  header. `fetchSite` can be `cross-site`. A request that repeats one of these
  fetch metadata headers does not reach the callback. Validate the asset route,
  fetch metadata and per-frame credential in the callback.
  Return `true` to keep the path, a replacement pathname to remove the credential
  before routing, or `false` to fall through to the regular policy. The query
  string is preserved. Both the original and replacement paths must pass the
  same pathname checks. Dot segments are rejected, including percent-encoded
  forms and segments separated by an encoded slash or backslash.
  Configure CORS for admitted assets at the host.
- `allowUnauthenticatedPages` opens ordinary GETs on unambiguous paths outside
  `/api` and its descendants. Put protected reads under that prefix or apply
  their own guard. A request from another site still needs origin-free document
  navigation metadata to use this option.
- `launcherCredential` accepts a `header` name and `token`. Use a dedicated request
  header and scope this policy to routes the launcher can access. The adapters
  strip the header even when its value is invalid. Use `onLauncherRequest` to
  handle verified launcher requests, or check `launcher` on a successful
  `decideLocalAccess` result when building a custom adapter. On a route whose
  credential is `mcp-bearer`, set by `credential` or `credentialForRequest`, the
  launcher header does not admit the request. It is still stripped, and the
  route requires the launch bearer in both modes. Public page and opaque asset
  exceptions never apply to that classification. With the `shell-cookie`
  classification, the existing public page and opaque asset exceptions still
  run before the cookie requirement.
- `jsonBodyPolicy` requires JSON when HTTP framing indicates a body. A transfer
  encoding is treated as a body because the guard runs before the stream is
  read. Use `exemptPaths` for exact application paths, excluding query strings.
  `exemptRoutes` also exempts prefixes and patterns, optionally by method, and
  `requiredRoutes` requires JSON for state changes there even without a body.
- `requireLoopbackPeer` refuses every request from a non-loopback address.
  `refuseOriginPaths` refuses any `Origin` header, your own included, on
  internal callback paths. `caseInsensitiveAuthority` ignores letter case when
  comparing `Host` and `Origin`.
- `credentialExemptRoutes` names routes a direct local caller reaches without a
  shell cookie or bearer, such as a sign-in exchange. The other checks still
  apply. Upgrades and `mcp-bearer` routes are never exempt.
- The adapters take `refusalCodes` and `refusalBody` to change what a refusal
  response says. Statuses come from `refusalStatuses`.
- `hasLocalAccessShellCookie` checks the shell cookie outside a request
  decision, for example on a lock screen.
- Pass `shellCookiePath` to `createLocalAccessSecretStore` to set a path other
  than `/`. Send the result of `clearCookie({ origin })` as `Set-Cookie` to expire
  the matching cookie.

## Changing modes

Ask the agent to check local access (`settings.local_access.get`) or to lock it
(`settings.local_access.set` with `{"mode":"locked"}`). The change takes effect
immediately. To reopen, request `{"mode":"open"}` and approve the card yourself.
Editing the settings file cannot confirm that change.

If an MCP client gets **401**, its token may be missing, incorrect or left over
from an earlier launch. Copy the current token from the shell location named in
the lock result (`tokenLocation`). Update the client's secure credential storage
and reconnect. Keep the token out of chat, plain-text files and agent environments.
