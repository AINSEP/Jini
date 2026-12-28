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
it launches without credential lookup. By default each call owns its child. Activation
and revision are checked before and after vault resolution and after execution. Credentials
are redacted from JSON results and all errors use fixed text without an upstream cause.
The host owns deadlines, configurable result size limits, credential custody, and approval cards before spending, posting, sending, or deleting. Plugins and tools are available by default.

For repeated reads, pass `canReuseReadOnly(scope)` to the caller's options. Match exact
trusted tool scopes and admit them only when the provider credential may remain in an
idle child. Each call still needs its own grant when credentials are required. Reuse
requires the same scope, contained launch entry and credential environment. The caller
holds at most one idle child for 30 seconds. Call and await `closeIdleSession()` on
disable, disconnect or teardown, and abort active calls through their request signals.
Writes must use the default per-call child and the host's per-call approval.


## Service binding

Call `definePluginServiceContribution` with `kind` (`channel`, `feed-parser`, or
`offline-schema-upgrade`), host scope, descriptor filename, parser and adapter validator.
Descriptors use the existing `{ id, module, label? }` provider contribution shape.
Service IDs may contain hyphens. When contributing directly to a core provider registry,
choose IDs in that registry's stricter `[a-z][a-z0-9_]{0,63}` grammar; loading a service
preserves the registry’s tool identity and discovery contract.
For a channel, `parseChannelServicesFile` is the parser and `asPluginChannelService` the validator:
the created adapter must have `bind()`.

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

Install `@jini-ai/mcp` in the host that launches the connector. Set
`JINI_PLUGIN_MCP_MODULE` in `runtime.launchEnv` to the file URL returned by
`import.meta.resolve('@jini-ai/mcp')` from the host. The same binding works for
installed packages and extracted plugin archives. For connector-specific native
libraries, such as the Email drivers, the host can set `NODE_PATH` to its
absolute dependency directory. Keep these values out of vault credentials and
tool arguments.

Use the per-plugin README to map the vault fields and host write approval to a
single-use credential grant. Keep a host-owned instance for connectors that
buffer inbound messages between polls. A fresh stdio child is appropriate for
individual calls that do not depend on a surviving inbound connection.

### Start a task from a paired channel

Load `jini-channel-services.json` through the channel contribution, then bind one
`bindChannelTasks` instance per workspace and connected account. Supply scoped credential
lookup, peer pairing, the standard delivery approval, and the host's existing task entry
point. Pass that entry point the supplied idempotency key so replays of a provider event
resolve to the original run. A paired peer can send `/task followed by the request`.
Override the slash command with `taskPrefix` if needed. Hosts can also route ordinary
paired text to their chat entry point with `onMessage`.

For polling connectors, serialize polls per connection, and persist the returned cursor
only after the entire batch has been accepted. A rejected call can be retried from the
last saved cursor. For webhook connectors, mount the provider's GET and signed POST
handler and return its status only after dispatch succeeds. Keep the original request
bytes for signature verification. Use a dedicated connection for each account, close it
on disable or credential changes, and rebind after credentials rotate. Provider credentials
and the host's route and run composition are supplied by the consuming application.
