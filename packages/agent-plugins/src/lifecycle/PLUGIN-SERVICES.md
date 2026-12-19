# Installed plugin host services

`@jini-ai/agent-plugins/lifecycle` exports `createPluginStdioCaller` and
`definePluginServiceContribution`. These are host APIs. Keep them outside tool input schemas.
Continue to use the existing run tool view and per-run catalog to select model tools.

## Stdio binding

Supply every port in `PluginStdioPorts`:

- `resolveRevision({ scope })`: use the existing lifecycle activation/trust and installed
  revision reader. Return null on disabled, untrusted, missing or ambiguous selection.
  Return that revision's archive digest, absolute root, and server-to-relative-entry map.
  Read entries from the revision's manifest, never from model arguments.
- `assertContained`: bind `lifecycle.assertContainedOnDisk`. It rejects lexical traversal
  and filesystem escapes, including symlinks. Installed digest directories must remain immutable.
- `runtime`: host executable path and nonsecret launch environment. For an Electron host,
  `ELECTRON_RUN_AS_NODE` belongs in `launchEnv`, never the secret connection environment.
- `credentialEnv`: host vault reference to environment map. Return only the scoped credentials
  required by this server. No vault values pass through model arguments or persistent config rows.
- `open`: bind existing `@jini-ai/mcp/federation/stdio` `createDefaultConnect` with a
  per-call resolver returning the supplied resolved `launch` unchanged. Supply the host's
  federation limits/config and client identity, and use the existing spawn adapter. Its
  credential scrubbing derives from `launch.env`; the resolver must preserve `launchEnv`
  separately. The caller owns closing the returned session. Never log the launch object.

Issue a grant with `issueCredentialGrant({ scope, credentialRef })` after host authorization.
Pass it as `call(request, { grant })`; it serializes to `{}`, belongs to one caller instance,
can be consumed once, and is bound to workspace, plugin, revision, server and tool. Omitting
it launches without credential lookup. One child/session serves exactly one call. Activation
and revision are checked before and after vault resolution and after execution. Credentials
are redacted from JSON results and all errors use fixed text without an upstream cause.
The host still owns deadlines, result size limits, credential custody and tool admission.

## Service binding

Call `definePluginServiceContribution` with `kind` (`channel`, `feed-parser`, or
`offline-schema-upgrade`), host scope, descriptor filename, parser and adapter validator.
Descriptors use the existing `{ id, module, label? }` provider contribution shape.
Service IDs may contain hyphens. When contributing directly to a core provider registry,
choose IDs in that registry's stricter `[a-z][a-z0-9_]{0,63}` grammar; loading a service
does not change registry admission rules.
Modules default-export a synchronous `{ create({ scope }) }` factory. The factory returns
an adapter implementing the host's contract; the injected validator checks that adapter.
Factories receive only captured host scope. Bind additional host capabilities in the
composition root, without putting credential bytes in descriptors.

Pass the definition through `lifecycle.loadPluginContributions` and offer results to
`contributeProviders` with the existing provider registry for that contract. Keep one
registry per host scope. The standard executable loader enforces activation even if a
caller requests `requireActive: false`; digest trust and contained imports stay in the
existing lifecycle owner. Channels retain host-owned pairing/delivery policy; feed parsers
return data for host validation; offline schema upgrades run only when the host explicitly
invokes their adapter. Nothing publishes these services to a model or automatically runs migrations.

### Bundled messaging and calendar connectors

Install `@jini-ai/mcp` in the host that launches the connector. For plugins
running from an extracted archive, set `NODE_PATH` in the trusted nonsecret
`runtime.launchEnv` to the host's absolute dependency directory containing
`@jini-ai/mcp` and any connector-specific runtime libraries. Connector entry
points resolve those libraries through Node and import the resolved modules.
Keep this path under host control and out of the plugin credential grant and
tool arguments.

Use the per-plugin README to map the vault fields and host write approval to a
single-use credential grant. Keep a host-owned instance for connectors that
buffer inbound messages between polls. A fresh stdio child is appropriate for
individual calls that do not depend on a surviving inbound connection.
