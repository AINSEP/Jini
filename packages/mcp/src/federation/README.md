# federation

Server-side MCP federation: connection config, admissions, approvals, hosted stores and transports.

## Wiring

`external-mcp-admissions.ts` takes the host's redacting failure report (its own log line and formatter; Jini never writes the console) through
`createServerAdmissionsReader({ reportReadFailure })`; the host binds it once (its external MCP
host-copy module) and its callers import the bound `readServerAdmissions` from there.

`external-mcp-probe.ts` (`@jini-ai/mcp/federation/external-mcp-probe`) takes the host's collaborators through
`createExternalMcpProbe({ host })`: `readEnabledConfigs({ deps, workspaceId })` (the host's bound hosted-store read
over its own deps bag), `connectHttpSession` (its HTTP MCP session binding, the default `connect`), `reauthRequired`
(its reauthorization error: code, settings link), `reauthResponseText` (its outward 409 copy for a row parked
`needs_reauth`; Jini never copies the error's stored message into a response), `settingsDeepLink`, `reauthCode` (the legacy code for a
reauthorization found during the call) and `connectFailureText` (its credential-free connect-failure copy). The host
binds it once in its external MCP host-copy module and its route and tool callers import the bound
`probeExternalMcpServer` (and the host's own `ExternalMcpProbeServiceDeps`) from there. It lives here rather than in
`external/` because it composes `hosted/probe.ts` and `adapter.http.ts` (subpath isolation keeps `external/` off them).

### Saved stdio servers

On hosts that permit administrators to launch local commands, bind `host.connectStdio` to the
same `createDefaultConnect` factory and launch resolver used for federation. The admin probe
resolves the enabled saved entry, initializes the process, lists its tools, and closes it before
replying. Local failures include the specific diagnostic with credentials redacted.

SQL hosts that accept a working directory should add a nullable `cwd TEXT` column to the server
table and forward the optional `cwd` field from the save request. Omit it to retain a saved
directory. An empty string clears it. Existing rows inherit the launcher's default directory.

### Last verified connector metadata

`createConnectorMetadata` uses injected durable storage, descriptor sanitation,
clock, current read-grant check and the existing selected connector discovery port.
Keys include scope, connector ID and the existing admission revision; changing the
endpoint identity must change that revision. Persisted descriptors start `stale`
after restart. `describe` performs no connection check; missing entries are explicit.
Returned descriptors carry `metadata.connector` with freshness and verification time,
which the existing run catalog preserves in search and describe responses.

`refreshGrantedRead` checks an existing read grant before discovery and again after
it. It rejects a live tool unless classified as read-only, stores sanitized metadata
and returns the refreshed descriptor. Failed refreshes retain old descriptors as
stale. The host binds refresh to its existing federation connection/discovery and
keeps credentials inside that transport. The host must sanitize descriptions and
schemas as well as metadata; raw endpoint/config/credential records are never inputs.

This helper stores no executor and grants no access. Use it in the existing
`prepareRun` integration and selected connector's owning executor refresh path;
that executor still enforces current grants before forwarding. Do not treat stale
metadata as a live registration or broaden a frozen run's tool view: a refreshed
catalog that changes the admitted set needs a new run. Store adapters must isolate
keys and atomically replace records. `describe` takes trusted host-selected keys,
so authorize the requesting scope before disclosing those descriptors.
