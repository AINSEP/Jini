# HTTP kit API after integration

Every public callable takes a required argument object, followed by an optional
argument object when options exist. Payload objects can themselves be the required
object. Express callbacks and native interfaces retain the
signature declared by their owner. Removed and relocated exports are listed in CHANGELOG.md.

| Entry | APIs and injected ports |
| --- | --- |
| `.` | `ok({ value })`, `err({ error })`, `defineJsonRoute(requiredSpec, options?)`, `mountJsonRoute({ app, spec, deps, adapter })`; handlers use `({ input, deps }, { signal? })`; registrars generally use `({ app, deps, adapter })`. |
| `./rate-limit` | `createRateLimiter({ profile, clock, store })`, `createMemoryCounterStore({})`, `resolveClientIp({ source, policy })`; await `check({ key })` and `size({})`; the clock implements core `nowMs()`. |
| `./middleware` | `rejectOversizedJsonBody({ maxBytes, errorResponseFactory })`, mounted after the host's bounded JSON parser. |
| `./verified-origin` | `new OriginRegistry({ repo })`, `new InMemoryOriginSettingRepo({ seeds })`, `normalizeOriginCandidate({ rawUrl })`, `createVerifiedOrigin(evidence)`, `VerifiedOriginRequestContext`, explicit configured-origin/boot policy; errors take `{ message }`. |
| `./observability` | `logCompletedRequest({ requestId, method, routePattern, statusCode, durationMs }, { logger?, logRequests?, slowRequestMs? })`. The host owns request tracking and logging opt-ins. |

All entries have Node runtime metadata. Settings routes belong to `@jini-ai/cms/http/settings`; HTTP kit has no CMS
dependency. Neither adapter depends on a concrete storage, identity, logging or tracing provider.
Daemon route packs and read-only policy moved to the daemon HTTP and policy entries.

```ts
import express from 'express';
import { defineJsonRoute, mountJsonRoute, ok } from '@jini-ai/http-kit';

const app = express();
app.use(express.json());
const adapter = { resolvedPortRef: { current: 4000 }, env: {},
  allowedOriginsEnvVar: 'APP_ALLOWED_ORIGINS', webPortEnvVar: 'APP_WEB_PORT',
  bindHostEnvVar: 'APP_BIND_HOST' };

const echo = defineJsonRoute<{ msg: string }, { echoed: string }, void>({
  method: 'post', path: '/echo',
  parse: raw => ok({ value: { msg: String((raw.body as { msg?: unknown })?.msg ?? '') } }),
  handle: ({ input }) => ok({ value: { echoed: input.msg } }),
});
mountJsonRoute({ app, spec: echo, deps: undefined, adapter });
```

The Express mounting adapters do not choose a listener, application path layout,
environment variable name, principal header, site identifier or observability provider.

Origin validation functions come directly from `@jini-ai/core`. Configured parsing
and boot assertions take `{ config, env }`; malformed entries are dropped per
request and rejected at boot. Origin contexts require explicit `env` and all three
variable names (`allowedOriginsEnvVar`, `webPortEnvVar`, `bindHostEnvVar`).
`registerApiBearerAuthMiddleware({ app, tokenConfig, env }, { trustLoopbackPeers? })`
and `requireStrictBearerToken({ tokenEnvVar, env }, { exemptPaths? })` use explicit
environments. `registerApiOriginGuardMiddleware({ app, deps })` requires those
origin variable names and environment within `deps`.

`sendApiError({ res, status, error })` writes the standard API envelope. Build errors and
envelopes with `createApiError` and `createApiErrorResponse` from `@jini-ai/protocol`.
`timingSafeTokenMatch({ presented, expected })` supplies core's comparison port
using Node's timing-safe equality.

### Raw Node hosts

- `./node-bridge` provides `createNodeDispatcher({}, { metadataPolicy: {} })`. The
  policy opts into a 4,096-character URL ceiling, an origin-form target, unique
  query and header names, and the route table's HTTP methods. Without that
  option, existing dispatcher matching is unchanged. Use `allowMethod` with a
  list or a function of `{ path }` returning a list to restrict methods. The
  list is sent as the `Allow` header on a policy 405.
- Register bounded routes with `dispatcher.server.route({ method, path, handler,
  maxBodyBytes })`. The dispatcher refuses an oversized body before calling the
  handler. Use `readBoundedBody({ incoming }, { maxBytes, contentTypes })` for a
  direct request. If rejecting unread bytes, reply with `Connection: close`.
- `sendWebResponse({ response, res }, { defaultHeaders: true, closeOnError: true })`
  supplies missing security headers, closes after error responses, and cancels
  the producer if the client leaves. Pass a Web byte stream as the response body
  to forward already-framed events without reframing them.
- `./node-listener` provides `createNodeListener({ port, dispatcher })`. Its
  default bind is `127.0.0.1`, and port `0` requests an ephemeral port. After
  `start()`, `origin()` reports the bound origin. Requests above the header
  count or byte limit receive `431`. The listener rejects overload
  with `503` and `Retry-After`, and `stop()` drains active responses up to its
  shutdown deadline.
- `./health` provides `livenessRoute({ deps })`, `readinessRoute({ deps })`, and
  `versionRoute({ deps })` as plain route data. Inject `getVersion` and, if needed,
  an async `checkReadiness` returning `{ ok, checks }`.
- `isTrustedOrigin(request, policy)` compares the direct Host and optional
  Origin. Configure listener and public origins in canonical form, such as
  `https://example.com` with no trailing slash or explicit default port. A
  public authority must also pass an explicit method and path check.
  `./request-id` provides `resolveTraceIds(headers, { mint })`; use Node's
  lowercase header map or Web `Headers`.
- `./observability` provides `trackNodeRequest({ incoming, out, observability })`.
  Call the dispatcher inside the returned `run` scope, and use `markRequestRoute`
  from `onRouteMatch` to label completions with route templates, not raw URLs.
- `createMemoryCounterStore({}, { maxKeys })` can bound limiter storage. A full
  store reclaims expired keys without evicting live windows. If there is no
  slot to reclaim, the check rejects with `CounterStoreCapacityError`.
