# @jini-ai/http-kit

Framework-level HTTP transport, guards and route-pack registration, with no domain.
Request parsing, response serialization, same-origin validation and Express mounting
are reusable primitives. Express hosts mount them on an existing app. Raw Node hosts
can opt into a loopback listener with `createNodeListener`, which binds only when started.
Daemon routes and their manifest now live in `@jini-ai/daemon/http`, and tool attenuation
lives in `@jini-ai/daemon/read-only-tools`. CMS settings live in `@jini-ai/cms/http/settings`.

## Install

```sh
npm install @jini-ai/http-kit express
```

HTTP Kit installs Core and Protocol. Its default route helper uses the host's Express
parser for deferred body parsing. Express 4 or 5 is a required peer. Raw Node adapters
do not import Express.
There is no daemon, agent-runtime or CMS dependency.

## Surface

- The Express `mountJsonRoute` and its route-spec shapes; the framework-free vocabulary (`Result`, `jsonRoute`, `validationError`, `statusForError`, origin checks, SSE stream) is `@jini-ai/core/contracts/server`.
- Express request parsing and `sendApiError`.
- Origin and bearer guards, including core's canonical origin validation and Node token comparison.
- Route registration inventory and `mountPackHttp`; SSE streams and reconnect cursors come from core.
- `./rate-limit`, `./middleware`, `./observability` and `./range`.
- `./dev-proxy` exports `createDevProxyRequestHandler({ devProxyUrl, basePath })`, `createDevProxyUpgradeListener({ devProxyUrl, basePath })` (the host decides whether to attach it; the module reads no environment), `resolveDevProxyPath({ url, basePath })` and `stripHopByHopHeaders(headers)`: a streaming same-origin reverse proxy to a frontend dev server, including the WebSocket HMR upgrade.

- `rate-limit` exports `createRateLimiter({ profile, clock, store })`,
  `createMemoryCounterStore({})`, and `resolveClientIp({ source, policy })`.
  Await `limiter.check({ key })` and `limiter.size({})`. Each limiter owns a
  dedicated async counter store and serializes its checks across storage awaits.
  Window/max/burst values and proxy trust policy are supplied by the host.
- `middleware` exports `rejectOversizedJsonBody({ maxBytes, errorResponseFactory })`.
  Mount it after JSON parsing. The response factory receives `{ maxBytes, bodyBytes }`
  and returns the host's error envelope; oversized bodies receive status 413.
  The host parser still owns the limit on memory allocated while parsing.

## Local access

Import from `@jini-ai/http-kit/local-access`. Copy the [Local access guide](docs/guides/local-access.md)
into the host guide. Bind to loopback only. A public proxy that rewrites Host
can expose the open listener to remote clients. Forwarding headers carry no authority.

```ts
import {
  createLocalAccessMiddleware, createLocalAccessModeStore, createLocalAccessPack,
  createLocalAccessSecretStore, createLocalAccessUpgradeGuard,
} from '@jini-ai/http-kit/local-access';

const secret = createLocalAccessSecretStore();
const modes = createLocalAccessModeStore({ checkpoint, confirmUnlock });
const access = { origin: listenerOrigin, modes, secret };
// Register public handlers first. All remaining routes require local access.
app.use(createLocalAccessMiddleware({ ...access, isUpload }));
server.on('upgrade', createLocalAccessUpgradeGuard({ ...access, accept }));
const pack = createLocalAccessPack({ ...access, policy, tokenLocation, deliverToShell });
```

- Use the listener's canonical HTTP(S) origin including any nondefault port.
  Register explicit public routes first. Mount the middleware on protected APIs
  (including MCP) before parsers and CORS. A same-origin plain-text beacon on a JSON route
  gets HTTP 415 (`JSON_REQUIRED`). Keep user authentication and authorization
  on protected routes, including GETs, even when local access is locked.
  In Node pass the same middleware a request, response and continuation. Make the upgrade guard the **only**
  upgrade listener and pass the WebSocket handler as `accept`. Classify uploads
  from trusted route definitions. Other writes default to JSON.
- `decideLocalAccess(request, policy)` accepts `LocalAccessRequest` (method, rawHeaders,
  optional route) and `LocalAccessPolicy` (origin, secret, optional mode and opaqueOrigin).
  `LocalAccessOutcome` has either `ok: true` or `ok: false` with status, code and message.
  Use raw pairs to preserve duplicate Host fields.
- Share one `LocalAccessSecretStore` per launch. Deliver `secret.cookie({ origin })`
  privately to the shell on locked startup. Display `secret.token()` only in the
  trusted view identified by `tokenLocation`. Cookie names include the port.
  Browsers still send cookies across ports on the same hostname.
- Share one `LocalAccessModeStore` across listeners and tools. Its get/set/subscribe
  interface defaults to open. Feed settings snapshots to `modes.observeDisk(value)`.
  Supply a separate trusted synchronous checkpoint (read/write) to retain the
  lock across restarts. Without it state lasts for this process only.
- Compose the pack through `createDaemon` and `registerPackTools` with the host's
  `createToolRegistry` and authorization policy. The set tool delivers its
  Set-Cookie result synchronously through `deliverToShell` before locking.
  Only mode and tokenLocation reach the agent. The host's `confirmUnlock`
  must obtain a fresh authenticated human decision via the supplied execution
  options. Missing confirmation denies unlock.

### Opaque previews

By default, `opaqueOrigin: 'refuse'` rejects `Origin: null` with HTTP 403
(`ORIGIN_NULL`), even with a valid bearer. For a trusted sandboxed preview,
set `opaqueOrigin: 'bearer-only'` on the policy or adapter options. In both
open and locked modes, send `Authorization: Bearer <token>` with the current
launch token. A missing or invalid bearer returns HTTP 401
(`ORIGIN_NULL_TOKEN_REQUIRED`), even with a valid shell cookie.

Browsers can mark opaque frames as `Sec-Fetch-Site: cross-site`. Only a
bearer-authenticated `Origin: null` request gets this exception. Host and
JSON checks still apply. The option grants no CORS permissions. A browser
fetch with Authorization needs separate host handling for the CORS preflight,
which carries no bearer.

**Risk** — Unrelated sandboxed documents can also send `Origin: null`.
Anyone who obtains the token can reuse it for the rest of the launch.
Keep it out of untrusted preview code.

## Raw Node listener

```ts
import { livenessRoute } from '@jini-ai/http-kit/health';
import { createNodeDispatcher } from '@jini-ai/http-kit/node-bridge';
import { createNodeListener } from '@jini-ai/http-kit/node-listener';

const dispatcher = createNodeDispatcher({}, { metadataPolicy: {} });
dispatcher.server.route(livenessRoute({ deps: { getVersion: () => '1.0.0' } }));

const listener = createNodeListener({ port: 0, dispatcher });
await listener.start();
console.log(listener.origin());
// Call await listener.stop() during host shutdown.
```

Port `0` selects a free loopback port. The listener caps header bytes, header
count and concurrent work. Its `stop()` waits for active responses and closes
remaining connections at the shutdown deadline. Set `maxBodyBytes` on routes
that accept a body. For path-specific method restrictions, set
`metadataPolicy.allowMethod` to a function of `{ path }` returning the permitted
methods. A rejection includes those names in the `Allow` header.

## Replaceable seams

`JsonRouteSpec.parse` and `handle` let hosts supply custom request handling. Pack services
are resolved by core before the HTTP registrar sees them. Duplicate-route detection catches
collisions during mounting, rather than letting the first registration silently win.
The Result/ApiError pipeline folds anticipated errors into one response path; unexpected
exceptions remain redacted with host-owned diagnostic reporting.

Define packs with `definePack({ name, deps, services }, { http })` from core;
the HTTP registrar belongs in the optional second argument. Mount the composed
packs with `mountPackHttp({ app, packs, daemon })`.

Express mounting is fixed. A switchable Fastify transport was removed on 2026-07-22 because
no consumer used it and maintaining every route twice imposed recurring work. Its implementation
and rationale remain on `future/fastify-transport` in `FASTIFY-TRANSPORT-PARKED.md`.

Settings routes and their CMS adapters now live at `@jini-ai/cms/http/settings`; this
package has no CMS dependency. The verified-origin registry (`@jini-ai/core/contracts/server/verified-origin`)
is a separate canonical-origin registry with required configuration evidence and
repository ports; it does not infer trust from request headers. Its canonical-origin
request type is `VerifiedOriginRequestContext`.

Origin guards require `env`, `allowedOriginsEnvVar`, `webPortEnvVar` and `bindHostEnvVar`
in the required context/dependencies. The host selects these names; the guards never
read ambient environment state. Core owns the validation functions and requires
`{ config, env }` for configured-origin parsing. Parsing stays lenient per request;
`assertValidAllowedOrigins({ config, env })` is strict at boot.
Bearer gates require their environment and token variable names in argument one;
`trustLoopbackPeers` and strict `exemptPaths` remain argument-two options.
`timingSafeTokenMatch` binds core's injected comparison port to `node:crypto`.
The async limiter uses core `Clock.nowMs()` and keeps non-empty-key validation.

`./observability` supplies `logCompletedRequest`. The host tracks each request and supplies
its request ID, bounded route pattern, status and elapsed time. Logging is disabled until
the host opts into all requests or a slow-request threshold.


## Wiring

`mountJsonRoute({ app, spec, deps })` takes a server-neutral spec (`defineJsonRoute`, from
`@jini-ai/core/contracts/server`) plus the route's own small deps type; host policy arrives as
`spec.ports` (`workspace`, `authenticate`, `authorize`, `onError`, `onReturnedError`). A handler
calls `authorize({ permission, entityType }, { entityId })` at its chosen point; a by-id route
passes `entityId` and the port receives it as its second argument, while an id-free call reaches
the port with the required arguments alone. Example: the CMS redirects specs, mounted by a host
whose `authorize` port hands `entityId` to its RBAC check. `entityType` is optional; when the
handler omits it the port's arguments carry no `entityType` key.

Request context and replies (opt-in per spec; a spec that declares none behaves exactly as before):

- `readHeaders: ['Idempotency-Key']` hands `raw.headers` (lower-cased keys, absent headers left out).
- `requestFacts: true` hands `raw.facts`, resolved per request by the host's injected
  `ports.requestFacts({ req, deps })` (its proxy-trust answer). Mounting such a spec without that
  port throws at mount time.
- `responseHeaders: { 'cache-control': 'no-store' }` is set on every answer of the route, before
  the body cap and workspace gates, so refusals carry it too.
- A handler returns core's `routeReply({ status, body?, headers? })` for 429 + `Retry-After`,
  304 + `ETag`, or a bare 204: headers are set, and with no `body` the answer is `res.status(s).send()`.
- A raw spec's `raw.readBody({ type: 'raw', mediaType, limit })` / `({ type: 'urlencoded', limit })` reads
  the body only when the handler calls it — after its gates — through Express's own `raw` / `urlencoded`
  parser (never inflating), answering `{ ok, value }` or a neutral `refusal` (`too-large` with its limit,
  `media-type`, `unsupported-encoding`, `malformed`, `aborted`, `size-mismatch`, `unreadable`, and
  `incompatible-read` for a later call whose options differ from the first, since the stream is read
  once; identical options reuse the first outcome). The host
  registers NO parser ahead of such a mount; one registered ahead still wins (the read reports its body).

Raw routes: `mountRawRoute({ app, spec, deps, adapter })` with a `defineRawRoute` spec serves HTML,
streams, uploads, downloads and redirects that set cookies. It takes the same `ports` and opt-ins
and runs the same gates in the same order as `mountJsonRoute`; `handle({ raw, deps, context,
authorize }, { signal })` returns a web `Response`, written back with every header (each
`Set-Cookie` separately) and its body (streamed, and cancelled when the client leaves). `raw.body`
is whatever the host's per-route parser left (`express.raw` gives a `Buffer`). It mounts with
`app[method](path)`, never `app.use`, so route-table inventories see one route per spec.
A raw spec that sets `bufferedReply: true` is not streamed: its whole body is read and answered through
Express's `res.send(Buffer)`, so it gets `Content-Length`, the host app's ETag (Express's default weak one)
and a bodiless 304 for a fresh GET/HEAD (`If-None-Match` / `If-Modified-Since`), exactly as a hand-written
`res.send` route did (`raw-route-buffered.test.ts` compares both on the wire). Without it nothing changes.

A spec whose `successStatus` is a no-content status (204, 205, 304) answers with
`res.status(status).end()` and no body; every other success status is written through `res.json`.

See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/http-kit/API.md) for required/optional object contracts. Node runtime, ESM only.
Apache-2.0; see the repository NOTICE.

`authenticate` may answer `undefined` when the request carries no principal yet; the handler then
gets no `context` and the host's `authorize` port decides. A host uses that to keep a body refusal
from `parse` ahead of its missing-session failure (`adapter-ports.test.ts` pins the order).

## Design decisions

- [Reject ambiguous redirect URLs before normalization](docs/decisions/DR-001-redirect-normalization.md).
- [Background error reporting must contain its own storage failures](docs/decisions/DR-002-background-failure-containment.md).

### Agent plugin pages

Mount `registerAgentPluginPageRoutes` from `@jini-ai/http-kit/agent-plugin-pages`
once. Supply the host's workspace authorization, the lifecycle's
`findTrustedPluginPackages`, and the two readers from
`@jini-ai/agent-plugins/html-fragment`. Every active trusted plugin can declare a
fragment via `extensions.jini.page.html` in `plugin.json`. Fetch
`/api/agent-plugins/pages/<encoded-workspace-plugin-id>` for wrapped HTML and asset URLs.
The registrar rechecks authorization and activation for each asset request.
`PLUGIN_PAGE_FORBIDDEN` indicates absent workspace authorization.
`PLUGIN_PAGE_NOT_FOUND` covers unavailable pages and undeclared assets.

Native HTTP hosts can use `createAgentPluginPageHandler` from the same entry.
It returns a Web `Response` for the plugin ID and optional asset path in a
workspace the host has already authorized.

Pass `{ versionedAssets: true }` to put the revision digest in page-file addresses
(`/<plugin>/versions/<digest>/assets/<file>`), served with an immutable private cache header. A
request for any other digest is refused. A host using `createAgentPluginPageHandler` also has to
route that address and pass the digest as `assetDigest`.

For host navigation, add `route` and `label` next to `html` under
`extensions.jini.page`. Use a slash-prefixed route with letters, digits,
underscores, or hyphens in each segment. The optional `icon` and `group` are host
identifiers. The optional numeric `order` defaults to zero for sorting.
`readAgentPluginPageNav({ workspaceId, ports })` reads those declarations from
active trusted plugins in an already-authorized workspace and returns entries
with the plugin ID and an HTML view descriptor. Labels are plugin-provided
text. The host resolves route conflicts and renders the view using the
authorized page endpoint and the entry's plugin ID. Existing HTML-only
declarations continue to work with the page endpoint.
