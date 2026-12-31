# `@jini-ai/agent-plugins`

The package installs `semver`, `@cfworker/json-schema`, and `yauzl` itself.
The ZIP adapter still accepts the host-provided reader implementation.

> **Leon, this is you from the past. Do not try to merge `plugins` and `agent-plugins`.**

Support for **Agent Plugins**, an open, vendor-neutral spec (v1.0.0, published 2026-08-06; v1.1.0 and
later 1.x manifests are also accepted) for bundling Agent Skills and MCP servers into one portable
directory. Published by a Technical Steering Committee with maintainers from Amazon, Cursor, Google, Microsoft, OpenAI, and Vercel.
Source: https://developers.googleblog.com/agent-plugins-package-your-skills-tools-and-more/

If you are an agent reading this cold: this document is written so you don't need the source
article to understand the shape of a plugin or what this package provides. `PluginManifest` and
`McpManifest` (exported from the package root) type every field confirmed against the published
schemas (`AGENT_PLUGINS_SCHEMA_URL`, `AGENT_PLUGINS_MCP_SCHEMA_URL`), not inferred — both still
carry an index signature in case a future schema revision adds a field neither type has caught up
to yet.

**Extracted 2026-08-18** from `@jini-ai/plugins`, where this content used to live nested under a
`./agent-plugins` subpath. That package now only reserves the unrelated, unimplemented `./host`
format (Jini's own host-extension plugin system — a different concept entirely, see "Not this
package" below) — everything Agent-Plugins-shaped moved here, one level up, since there was no
longer a second format sharing the namespace to disambiguate against.
## Plugin and feature availability

Plugins and their tools are available without product-specific admission lists. Features default on. Require an approval card before spending, posting, sending, or deleting. Obtain consent before analytics or cookies. Keep secrets and credentials private.

Keep authentication on owner and admin API routes, owner credentials out of agent child processes, path traversal and symlink checks, SSRF and private-network checks, redaction, and shell sandboxing. Ignore unknown manifest keys. Give hosts configurable limits with generous defaults for reading user data.

## The problem this solves

Before this spec, shipping the same skill or MCP server to multiple agent clients meant
maintaining incompatible copies — every client used a different manifest format and directory
layout ("fork and drift"). Agent Plugins standardizes the packaging format only; each client still
decides its own install mechanism, permission model, and sandboxing.

## What a plugin looks like on disk

Portable Jini metadata lives in `plugin.json` under `extensions.jini`. The manifest parser returns
typed identity and presentation fields; `readAgentPluginMetadata({ value })` also reads advisory
metadata from partial manifests. `parseAgentPluginMcpConfig({ value }, { pluginManifest })` reads
`authMode`, `defaultTools`, `tokenAuth`, and `renamedTools` without a product namespace. Reviewed
`defaultTools.read` declarations must come from `plugin.json`, never an inline transport entry.

Portable manifests use `extensions.jini` and unprefixed MCP metadata. A malformed
`extensions.jini` entry is refused. Bundled publisher ids use the `jini/<name>` namespace.

A plugin is a directory. Example (this package publishes it as `@jini-ai/agent-plugins/ui-ux-design`):

```
ui-ux-design/
├── plugin.json                       # manifest — minimally { "$schema": ..., "name": "ui-ux-design" }
├── mcp.json                          # MCP server declarations (empty here — example only)
├── skills/
│   └── <skill-name>/
│       ├── SKILL.md                  # Agent Skills format: frontmatter (name, description) + body
│       ├── references/               # optional supporting docs the skill body links out to
│       ├── examples/                 # optional
│       └── scripts/                  # optional
└── com.anthropic.claude-code/        # client extension directory (§8.2) — example only
    └── hooks/
        └── hooks.json
```

`plugin.json` optional fields beyond `$schema`/`name`: `version`, `description`, `author`
(`{name, email, url}`), `homepage`, `repository`, `license`, `keywords` (string array), and
`extensions` — an object keyed by reverse-domain client namespace (e.g. `com.example.client`) for
client-specific data the schema assigns no semantics to.

`mcp.json` declares MCP servers under `mcpServers`, one of three explicit transport shapes — no
guessing which one a client should assume:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "local-validator": {
      "type": "stdio",
      "command": "./bin/validator",
      "args": ["--data", "${PLUGIN_DATA}/validator"],
      "env": { "CONFIG": "${PLUGIN_ROOT}/config.json" },
      "cwd": "${PLUGIN_ROOT}"
    },
    "deployment-api": {
      "type": "streamable-http",
      "url": "https://deploy.example.com/mcp",
      "headers": { "X-Tenant": "public-tenant" }
    },
    "legacy-events": {
      "type": "sse",
      "url": "https://legacy.example.com/sse"
    }
  }
}
```

`ui-ux-design/mcp.json` ships with an empty `mcpServers: {}` — a valid, working
example of the file's shape, not a real server declaration. Replace it (or delete it — `mcp.json`
is optional) the moment this plugin actually needs one.

A plugin can also have reverse-domain-namespaced directories at its root — §8.2 of the
specification: "the extension directory for a namespace is the top-level directory named after
it," contents entirely client-defined, and clients that don't recognize a namespace simply ignore
it. The spec's own example is `com.example.client/hooks/hooks.json` — using `example.com` the same
way an RFC does, since the spec assigns no real namespace to any actual client and publishes no
namespace registry. `ui-ux-design/com.anthropic.claude-code/hooks/hooks.json`
follows the same shape with a real client substituted in: `com.anthropic.claude-code` is a
plausible reverse-DNS guess (Anthropic controls `anthropic.com`; Claude Code is the client this
whole package was built inside), **not** a confirmed or registered identifier — nothing publishes
one. Content is illustrative only, per the same "no portable semantics" rule.

Discovery (how a client finds/installs a plugin in the first place) is explicitly out of scope for
the packaging spec itself — it lives in separate layers (Agentic Resource Discovery, an AI
Catalog format) that this package does not implement.

## What's in this package

| export | runtime | contents |
|---|---|---|
| `.` (root) | universal | `PluginManifest`/`McpManifest` types, `validatePluginManifest({ value })`/`validateMcpManifest({ value })` structural validators (plus `isPluginManifest({ value })`/`isMcpManifest({ value })` predicates), and the known path constants (`PLUGIN_MANIFEST_FILENAME`, `PLUGIN_SKILLS_DIRNAME`, `PLUGIN_MCP_MANIFEST_FILENAME`). No filesystem access, no DOM. |
| `./manifest` | universal | Strict manifest/MCP parsing and typed namespace readers; object structural validators are also re-exported here. |
| `./lifecycle` | node | Host-injected installation, activation, locks, digests, bundles, trusted files, reference resolution, ranking and MCP provisioning helpers. |
| `./lifecycle` packing | node | `createAgentPluginLifecycle(ports).packAgentPluginDirectory({ sourceDir }, { allowPaths, excludeNames, excludeSuffixes, includeTests })`; explicit allow-paths and their ancestors beat name exclusions; excluded descendants still skip. Suffix exclusions always win; test skips require `includeTests: true` to disable. |
| `./lifecycle/yauzl` | node | `createYauzlAgentPluginArchiveReader({ yauzl })`; the host supplies the ZIP reader from the installed dependency or another compatible implementation. |
| `./folder-zip` | universal | `zipFolderFiles({ files, maxBytes })`: packs picked folder `File`s into one stored-mode, binary-safe `.zip` `File` (the admin "Upload a folder" encoder). |
| `./folder-zip/node` | node | `zipLocalFolder({ path, maxBytes })`: the same encoder over a local folder; refuses symlinks/special files, bounds entries and bytes. |
| `./admin-surfaces` | universal | Plugin-owned admin surfaces: the contribution definition (host-named file), sandboxed-iframe/CSP/bootstrap helpers, the host-page message gate and the server-side action dispatcher. See "Admin surfaces" below. |
| `./admin-surfaces/client` | universal | `createAdminSurfaceClient(...)`: the self-contained surface-side protocol client a plugin's UI imports or copies. |
| `./admin-surfaces/node` | node | `createIssuedSignInCollector({ admitHttp })`: per-request (AsyncLocalStorage) registry of the sign-in links the connections port issued during one action, for the host page to open. |
| `./plugin-ui` | universal | Styling contract for plugin UI mounted in the host page: `scopePluginCss`, `scopePluginLookCss`, `createPluginUiLookController`, the layer order and the `data-jini-plugin` / `data-jini-look` attribute names. See "Plugin UI styling" below. |

The universal root handles structural validation. The separate Node lifecycle entry implements
local archive installation and host-owned activation policy; it does not implement remote catalog discovery.

## Plugin UI styling

Plugin pages read with `readAgentPluginHtmlFragment` mount in the host page's light DOM, inside a
`<div data-jini-plugin="<pluginId>">` root the reader adds. `readAgentPluginAsset` serves each
declared stylesheet wrapped as

```css
@layer host-base, jini-plugin, host-match, overrides, custom;
@layer jini-plugin {
  /* @font-face, @keyframes, @property … hoisted here */
  @scope ([data-jini-plugin="<id>"]:not([data-jini-look="custom"])) to ([data-jini-plugin]) { … }
}
```

so plugin rules beat host element rules in `@layer host-base` whatever their specificity, never
leak out of the root, and stay out of another plugin nested inside it. `:root` becomes `:scope`;
`@charset` is dropped; `@import`, `@namespace`, `@page` and unknown at-rules are refused with an
error naming the stylesheet. Keyframe, font-family and custom-property names declared by hoisted
rules stay document-wide, so prefix them per plugin. Unlayered host CSS beats every layer.

Each root shows one look, kept in `data-jini-look` (missing means `own`):

| look | layers in play |
|---|---|
| `own` | the plugin's stylesheet |
| `match-host` | plus host sheets in `host-match` (host colours, fonts, button and input shapes) |
| `own+overrides` | plus host sheets in `overrides` |
| `custom` | host sheets in `custom`; the plugin's stylesheet is switched off |

Load `plugin-layers.css` before any other host CSS that mentions `@layer`: a layer's order is fixed where
its name first appears, so a host that names `overrides` earlier ends up below `jini-plugin` ("a host
`@layer` override loses to plugin CSS; only unlayered rules win"). Put overrides in `overrides` or
`custom`, after the import:

```css
@import '@jini-ai/ui/styles/plugin-layers.css';
@layer overrides { [data-jini-plugin="calendar"] button { border-radius: 999px; } }
```

```ts
import '@jini-ai/ui/styles/plugin-layers.css'; // first, so the layer order is fixed
import { createPluginUiLookController } from '@jini-ai/agent-plugins/plugin-ui';

const looks = createPluginUiLookController({ document }, { looks: savedLooks });
looks.addSheet({ look: 'match-host', css: hostMatchCss });         // every plugin
looks.addSheet({ look: 'custom', css: myCalendarCss }, { pluginId: 'calendar' });
container.innerHTML = fragment.html;                                // from readAgentPluginHtmlFragment
looks.applyTo(container.firstElementChild!);                        // stamps the saved look
looks.setLook({ pluginId: 'calendar', look: 'match-host' });       // live, no reload
```

Several mounts of one plugin share its look, and roots mounted later pick it up in `applyTo`.
Use `onLookChange` for a host callback after a local switch. For the agent tool, supply a
`PluginLookPort` to `pluginUiLookHandler({ port })` in `./lifecycle/host-tools`. The handler
validates the input and awaits `port.set({ pluginId, look }, { principalId, signal })`. The
host authorizes the plugin, persists the choice by principal and broadcasts it to open pages.
Seed the controller with the result of `await port.get({ pluginId }, { principalId, signal })`.
A missing preference uses the controller default. The existing `{ setLook }` adapter remains
available.

### Host styles and compatibility

Use `diagnoseHostCss({ css })` during development to find unlayered element and `.jini-*`
selectors, including rules inside conditional blocks. Put every host rule that can reach a
plugin in a layer, even when the diagnostic does not recognize the selector. The host loads
the order statement before declaring layers and owns its button and input shape rules.

```ts
import {
  adoptFullCalendarStyles, createPluginUiLookController, hasCssScopeSupport, hostTokenAliasesCss,
} from '@jini-ai/agent-plugins/plugin-ui';

const selectorPrefix = !hasCssScopeSupport({ view: window });
const controller = createPluginUiLookController({ document }, { selectorPrefix });
const css = hostTokenAliasesCss({ aliases: {
  '--jini-text': '--app-ink', '--jini-surface': '--app-paper', '--jini-accent': '--app-brand',
} });
controller.addSheet({ look: 'match-host', css });
```

The aliases use live CSS variables. For older browsers, send the same capability choice to
the asset route and use `readAgentPluginAsset({ plugin, assetPath }, { selectorPrefix })`.
Prefix mode supports sibling mounts. Avoid nesting one plugin inside another in this mode,
because a prefix cannot express the scope boundary. Keep rules flat and avoid nested
`@scope` or sibling selectors on the root.

When the host owns all FullCalendar styles in a document, call
`adoptFullCalendarStyles({ controller, document, pluginId })` once for the plugin. It moves
active `style[data-fullcalendar]` rules into `jini-plugin.vendor` for every mount, observes
new and changed tags and restores the originals on `dispose()`. Call `refresh()` after
CSSOM-only insertion into an empty style element. Dispose this handle before destroying
the controller. Other libraries can use `controller.addVendorSheet({ pluginId, css })`.

### Isolating trusted mounts

Light DOM remains the default. When the host cannot layer its theme, pass a detached
element from the trusted fragment reader and the stylesheet text from its asset reader.

```ts
const unmount = controller.mount({ mode: 'isolate', container, root, scopedCss });
```

This creates an open shadow root on a new wrapper. The controller mirrors look and vendor
sheets across existing and future mounts. Inherited values, including custom properties,
still cross the boundary. Keep a reference to the fragment element for event handling,
queries and accessibility relationships. Call `unmount()` to release this mount or
`controller.destroy()` to release them all. This is style isolation for trusted UI.
For untrusted content, the host can provide a separate sandboxed iframe.

## Admin surfaces

A plugin can ship its own admin UI as static files the host renders in an
`<iframe sandbox="allow-scripts">` (never `allow-same-origin`). The surface has no server access:
it posts `action-request` messages, the host page checks origin (`"null"` for a sandboxed frame),
frame window, per-mount nonce, declared action and input schema, and forwards the request to a host
route whose dispatcher runs a host-provided handler. Full format, protocol and API:
[`src/admin-surfaces/README.md`](src/admin-surfaces/README.md).

Contribution file (the host names it, e.g. `<product>-admin-surfaces.json`, and passes it to
`defineAdminSurfaceContribution({ filename })`):

```json
{ "schemaVersion": 1, "surfaces": [ {
  "id": "connection-settings", "title": "Connection settings",
  "entry": "surface/index.html", "files": ["surface/app.mjs"],
  "actions": [ { "name": "save-selection", "input": { "type": "object", "properties": { "resourceId": { "type": "string" } }, "required": ["resourceId"] } } ],
  "csp": { "connect-src": ["https://api.example.com"] }
} ] }
```

Messages (all carry `protocol: "jini.admin-surface", version: 1`):
`init { mountId, bootstrap? }` host → frame once; `action-request { mountId, requestId, action, payload }`
frame → host; `action-response { mountId, requestId, ok, result | error: { code, message, retryable } }`
host → frame. Bootstrap data is short-lived (`expiresAt`, one minute) and served with
`Cache-Control: no-store`.

## Not this package: `@jini-ai/plugins` (`./host`)

`@jini-ai/plugins` is a **different, sibling package** — Jini's own host-extension plugin format
(manifest + `setup()` + hooks + activation), unrelated to the third-party Agent Plugins spec this
package supports. Do not confuse the two — "agent plugins" (this package, a
public spec) and "Jini plugins" (`@jini-ai/plugins`'s `./host`, Jini's own unbuilt format) share
the word "plugin" and nothing else.

## Plugins as subpaths

Every Jini agent plugin ships inside this package as its own folder and subpath:
`@jini-ai/agent-plugins/<id>` resolves to `<id>/plugin.json`, and `@jini-ai/agent-plugins/<id>/*`
reaches any file in that folder. Resolve the manifest (`require.resolve` or
`import.meta.resolve('@jini-ai/agent-plugins/vercel')`); its containing directory holds the
portable assets. Stage that directory beneath the host's bundled-source root, then call the existing
`seedBundledAgentPlugins({ layout, workspaceId, sourceRoot })`. Read contributions through trusted
installed-package readers. Seeding preserves digest selection and operator activation decisions.
A folder is packed again only when a file in it or in its published copy changed (a stat stamp kept
in `bundled-seed-records.json`). A host that ships sources inside an `.asar` archive, where stats are
synthetic, passes `sourceVersion` to `seedBundledAgentPlugins` to get the same saving.

A plugin folder imports nothing from a sibling plugin folder (`scripts/check-agent-plugin-content.ts`
and the packed-isolation gate refuse it), so resolving one subpath never loads another plugin's
files. Plugin folders sit outside `src/`: their `.tsx` examples are illustrative skill content and
must not enter the TypeScript compile root. `__tests__/` folders are not published. Provider
runtime code (charts, analytics, observability, payments) is not here; it ships as provider
plugins (`@jini-ai/provider-plugins/<provider>/*`).

## Scripts

```bash
pnpm --filter @jini-ai/agent-plugins build
pnpm --filter @jini-ai/agent-plugins typecheck
pnpm --filter @jini-ai/agent-plugins test
```

The build and typecheck include lifecycle test sources. Copied Node test options are
translated to Vitest registration, preserving per-test timeouts and platform skip conditions.

## Dependency overrides

mailparser brings in an affected domutils version through htmlparser2 10. If you install that peer,
override domutils in your app.

For npm, merge this into your app's root `package.json`:

```json
{
  "overrides": {
    "htmlparser2": { "domutils": "^4.1.0" }
  }
}
```

For pnpm, merge it into the root `pnpm-workspace.yaml`:

```yaml
overrides:
  'htmlparser2>domutils': ^4.1.0
```

The override needs Node 20.19 or later, or 22.12 or later, because domutils 4 is an ES module.
Reinstall to update your lockfile. Advisories: [GHSA-42h4-gpjh-8xhf](https://github.com/advisories/GHSA-42h4-gpjh-8xhf),
[GHSA-67qx-9g9r-35qr](https://github.com/advisories/GHSA-67qx-9g9r-35qr),
[GHSA-qx47-vpjg-465w](https://github.com/advisories/GHSA-qx47-vpjg-465w),
[GHSA-f3vc-4w2g-4762](https://github.com/advisories/GHSA-f3vc-4w2g-4762),
[GHSA-5pwf-qwq7-cwxj](https://github.com/advisories/GHSA-5pwf-qwq7-cwxj),
[GHSA-pvqx-4ghw-x6gp](https://github.com/advisories/GHSA-pvqx-4ghw-x6gp).

## Adding another plugin

Create `packages/agent-plugins/<id>/` with its `plugin.json` (name `<id>`), add its row to
`scripts/lib/agent-plugin-packages.ts`, and add `./<id>`, `./<id>/*` (exports and `jini.entries`)
and `<id>` (`files`) here. Shipped `.mjs` may import only `node:*`, same-folder files and
`@jini-ai/*` contracts; tests live in `<id>/**/__tests__/*.test.mjs` (node:test). Validate the
manifest and test installation through this package's existing lifecycle.

## Serving plugin tools over stdio

A Node plugin entry script can serve its tools with the lifecycle entry point. Each
request and response is one line of JSON-RPC 2.0 on stdin and stdout. Use stderr
for diagnostic output.

```ts
import { servePluginStdio } from '@jini-ai/agent-plugins/lifecycle';

const server = servePluginStdio({
  serverInfo: { name: 'example-plugin', version: '1.0.0' },
  tools: {
    echo: {
      description: 'Echo the supplied arguments.',
      inputSchema: { type: 'object' },
      run: (args, signal) => {
        signal.throwIfAborted();
        return args;
      },
    },
  },
});

await server.done;
```

The adapter answers `initialize`, `ping`, `tools/list`, and `tools/call`.
Tools receive an abort signal for client cancellation and server shutdown.
Successful calls return structured content and JSON text by default. A tool's
`renderText` can return a custom summary or `null` for structured content only.
Tool errors include a specific message and a code in `structuredContent`.
Protocol errors include a JSON-RPC error number and a code in `error.data`.

Stdin EOF or `server.close()` aborts active calls, stops responding, and invokes
the optional `onClose` hook once. `server.done` waits for cleanup and queued
responses. Stream and cleanup failures reject it with a `PluginStdioServerError`
and a typed `code`. Embeddings can supply their own `stdin` and `stdout` streams.

## Lifecycle API and ports

New public callables use `(requiredArgs, optionalArgs = {})`, with effects supplied as ports.
Create and retain one lifecycle per host context:

```ts
import { createAgentPluginLifecycle, createAgentPluginLayout } from '@jini-ai/agent-plugins/lifecycle';
import { createNodeAgentPluginEffects } from '@jini-ai/node-adapters/agent-plugins';
import { writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
import { readBootIdentity, withFileLock } from '@jini-ai/platform/fs/file-lock';

const layout = createAgentPluginLayout({ root: pluginRoot });
const lifecycle = createAgentPluginLifecycle({
  ...createNodeAgentPluginEffects({ withFileLock, writeJsonFileAtomicAsync, readBootIdentity }),
  layout,
  productName,
  extensionNamespace,
  bundledArchiveMagic,
  deliveryMode,
  seededEnabledPluginIds,
  retiredBundledPlugins,
  formatPluginToolPointer,
  mcpProvisioning,
  outboundGuard,
  fetch: ({ url }, options) => fetch(url, options),
}, { onEvent, readServerMetadata });

const downloaded = await lifecycle.fetchAgentPluginArchive({ url }, { signal });
const installed = await lifecycle.installAgentPlugin({
  archive: downloaded.archive,
  expectedSha256: downloaded.sha256,
  archiveReader,
  layout,
  workspaceId,
});
```

All names in the example are supplied by the host. There is no default storage root,
namespace, product name, bundle policy or archive framing. Preserve your existing framing
when adopting the package. Prefer pinned hashes for remote installations; trust-on-first-use
is an explicit choice in `installAgentPluginFromUrl`.

Filesystem effects use native `node:fs/promises` signatures and native FileHandles. Inject
instrumented native effects directly through `filesystem`; `createNodeAgentPluginEffects({ withFileLock, writeJsonFileAtomicAsync, readBootIdentity })`
(the platform functions, injected) provides the default. Clocks extend core `Clock` with `monotonicMs()` and `sleep({ ms })`;
IDs extend core `IdGenerator` with `random()`.

Generic locks are imported directly from `@jini-ai/platform/fs/file-lock`. Lifecycle activation
uses `withFileLock({ lockPath, run }, { timeoutMs: 15000, staleMs: 10000, pollMs: 10, ...effects })`.
Lock helpers, errors and constants are no longer members/exports of the lifecycle API.

Archive readers implement `entries({ archive })`; file entries expose `openReadStream({})`.
`createYauzlAgentPluginArchiveReader({ yauzl })` accepts the native library protocol explicitly;
no peer library is imported by the core. Fetch ports implement `fetch({ url }, requestOptions)`.
The outbound guard runs before every request and redirect. The host's fetch adapter must
pin DNS if its security policy requires protection against DNS rebinding.

Public callbacks also receive objects: `pluginIdOf({ item })`, `run({ lock })`,
`isProcessAlive({ pid })`, `onStaleLockRemoved({ holder })`, `onInactive({ plugin })`
and `now({})`. Lock ownership checks use `lock.assertHeld({})`. Constructors receive
named fields, for example `new AgentPluginInstallError({ code, message }, { cause })`.
`recordBundledAgentPluginDigests` accepts the clock override in its second object;
`findTrustedPluginPackages` accepts `orderByPluginId` and `onInactive` in its second object.

`parseAgentPluginMcpConfig({ value, extensionNamespace }, { pluginManifest, readServerMetadata })`
accepts optional namespace metadata separately. Strict parsing preserves standard object
shaped authors and older string authors. Inline transport fields never become reviewed-read
metadata. MCP provisioning helpers delegate to the host and notify only after success;
filesystem installation and federation remain separate operations with host-owned recovery.

The root predicates take `{ value }` and narrow that object's `value`. New code can use the
object-shaped `validatePluginManifest` and `validateMcpManifest` facades. Internal composition
factories are implementation details and are not package exports.

See [integration-extraction.md](integration-extraction.md) for the reconciliation, source mapping,
rewire ledger and verification commands. All verification is deferred by owner directive.

For a host that needs only activation, use `createAgentPluginActivations` with
`createNodeAgentPluginEffects({ withFileLock, writeJsonFileAtomicAsync, readBootIdentity })` instead of supplying unused network/provisioning
ports. Retain one returned object for the process lifetime. See `API.md` for the
object-shaped reads, filters and optional legacy metadata reader.

The installed-package index is cached in memory per ports object. A lifecycle built for one call
(such as the `createLifecycle` override for an admitted update) starts cold, so route repeated reads
(listing, reference resolution, activation changes) through the retained one. Listed plugin objects
are shared between callers; treat them as read-only.

### Host plugin readers

`lifecycle.resolveAgentPluginRefs({ pluginRefIds, workspaceLayout }, options)` uses the
workspace's activation record by default. To use a host-owned store, pass
`isEnabled({ workspaceRoot, pluginId })`, which may return a boolean or a promise. A failed
check returns `{ ok: false, reason }` even in read-only discovery mode. The reader does
not replace installed-package identity or bundled-digest checks.

An explicit `skill` must match a declared skill and never falls back. With no `skill`,
the resolver looks for a skill named after the plugin. Set `useFirstDeclaredSkill: true`
to use the first declared skill if that named skill is absent.

`buildAgentPluginSearchRegistrations` from `@jini-ai/agent-plugins/lifecycle/host-tools`
accepts optional `list({ workspaceId })` and `isEnabled({ workspaceId, pluginId })` readers
in its second argument. Search calls them after checking workspace permission. Supply
`list` when the workspace plugin store is not bound. Without the overrides, search
uses the workspace catalog and its recorded enablement.

### Extension namespaces

`extensions` keys in `plugin.json` are **host keys**. A plugin declares one entry per host it
supports, for example `"example-host": { "id": "publisher/stock" }` beside `"another-host": { "id": "publisher/stock" }`.

- A host reads only its own key, the `extensionNamespace` it passes to the lifecycle.
- Without a host namespace, exported parsers and validators read `jini`.
  A present malformed `jini` entry is refused, never bypassed.
  Passing a namespace explicitly reads only that key, with no fallback to another host.
- Publisher ids stay as declared. There is no alias between keys and no content rewrite.
- A customized fork (`zipCustomizedAgentPluginFolder`) gets `local/<name>` under every host key
  that declared an id, and loses every `renamedFrom` and `supersedes` claim, so no host sees the
  fork answer for, or retire, the package it was copied from.
- Bundled seeding never prunes other revisions of a plugin, so an operator-edited or uploaded
  same-name copy survives every boot. The bundled-digests ledger selects the build's revision; the
  other copies stay installed and unselected. Explicit install, update and replace still prune.

### Persistent plugin state (Layout B)

`@jini-ai/agent-plugins/persistent-state` is a build-free Node entry with declarations.
`pluginStatePaths({ workspaceRoot, pluginId })` gives one plugin's `package/sha256/`,
`memory/learned/`, `memory/notes/` and `data/` paths. `createPluginMemory` injects the
filesystem, the package containment primitive and a cross-process lock. Its plugin-facing
`learned` capability cannot select another id or write user notes. Defaults: 1 MiB learned,
16 KiB notes, 128 files per tier; callers may lower these caps.

`migratePluginLayout` moves legacy packages, memory and PLUGIN_DATA, preserving conflicts
and malformed installs for human repair. It records version 2 only after success and repairs
frozen package roots after interrupted moves. Lock files use workspace staging scratch.
Uninstall keeps persistent state by default; deleting it requires a matching confirmed preview.
The reserved workspace directory ids `staging`, `packages`, `memory`, and `data` are refused
as plugin ids so package state cannot overlap migration inputs or installation scratch.

The memory proposal belongs to the consumer and is not implemented by this neutral entry.
No version bump or publishing accompanies this workspace implementation.

Admin-screen actions can also be assistant tools. Declare `effect: "read" | "write" |
"destructive"` on each action in the host-named admin-surfaces contribution file;
omitting it means `write`. `buildAdminSurfaceActionTools` projects every declared
action as `<surface>_<action>` (hyphens become underscores); pass the returned
`additionalTools` to `createAgentPluginToolProjection.sync` alongside executable
tools. The host's existing plugin registry supplies the `p_<plugin>__` namespace.
Calls accept `{ payload: <declared input> }`, so object and scalar actions share
one tool envelope. The existing screen dispatcher validates input/results and
calls the same admitted handler host with the same scoped capabilities.

Bind the adapter's authorization port to the screen action permission and a fresh
active/trusted surface lookup, then use the host's existing confirmation policy
for writes and destructive actions. Set discovery `readOnly`/`sideEffects` from
the effect. Sync after activation changes: absent actions are withdrawn and held
handlers are revoked. A host may collect its issued sign-in URLs around dispatch;
return those URLs for the assistant to show. This adapter never opens a browser.

## App playbook plugin (template)

Guidance about one app (how it works, where each kind of request goes, what has gone wrong before)
belongs in a plugin the app owns, not in patches to its system prompt.

```
<app>-playbook/
├── plugin.json
└── skills/<app>-playbook/SKILL.md
```

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "<app>-playbook",
  "extensions": { "jini": { "alwaysLoaded": true } }
}
```

```markdown
---
name: <app>-playbook
description: How <app> works, which tool or page handles each request, and known pitfalls.
---

## How the app works
The main objects, how they relate, and what the person sees. A few lines each.

## Where requests go
| The person asks to... | Use | Not |
| --- | --- | --- |
| <request in their words> | <tool or page> | <the tempting wrong one, if any> |

## Pitfalls
- <rule>. Because: <what went wrong without it>.
```

- A hint about one tool goes in that tool's `usageNotes`. Routing across tools goes here.
- `alwaysLoaded` is metadata only. The host reads it with `readAgentPluginMetadata` (under its own
  extension namespace) and puts the skill body into the system prompt overlay on every turn.
- Every line costs context on every turn. Keep a cause with each rule, so it can be removed when the
  cause is gone.

## Wiring

The lifecycle value contracts (`InstalledAgentPlugin`, `SetAgentPluginEnabledInput`/`Result`, the
layout, uninstall and archive-reader ports, `PluginManifestAuthor`, `AgentPluginExport*`) are declared
in `@jini-ai/core/contracts/site/agent-plugins-lifecycle` and `./agent-plugins-manifest`. This package
imports them from core and keeps the runtime; `./lifecycle` and `./manifest` still re-export the names
as deprecated types until the next major. Hosts import them from core.

**Create-form tokens** (`tokensForCreate` from `./connect`). A host's create-site form collects
`{ [pluginId]: typed value }` from its own fields (offered services come from the host's inventory)
and calls `tokensForCreate({ values })`; `undefined` means "send the create input unchanged". The
host's create-form hook owns the inputs, the bridge and the copy; the receiving side validates with
`parsePluginTokenMap` and the host's limits.

MCP trust admission: hosts bind the lifecycle owner's `classifyAgentPluginMcpServerTrust({ server })` into the planners' positional `classifyTrust` callback (`stdio` always `requires-confirmation`) and read installed skills/`mcp.json` through `readInstalledSkillMarkdown`/`readInstalledMcpServers`/`readInstalledMcpServerIds`; metadata warnings arrive on `onEvent` as `agent-plugin-metadata-warning`.

## Plugin scopes

A host that shares one tool registry between several apps or surfaces can switch a plugin off for one
of them. A scope is a string the host chooses. It can only turn a plugin off: off for the workspace
means off in every scope, and no scope behaves as before. The record is
`scope-activations.json`, beside `activations.json`.

```ts
await lifecycle.setScopeAgentPluginEnabled({ workspaceRoot, pluginScope: 'app-b', pluginId: 'weather', enabled: false, actor });
const scopeFor = ({ run }) => scopeOfRun(run.id); // undefined: no scope
const gate = createAgentPluginToolGate({ workspaceId, ports }, { scopeFor });
```

`scopeFor` is also an option of `registerInstalledAgentPluginTools`,
`buildAgentPluginSearchRegistrations`, the connect dependencies, `registerAgentPluginExecutableTools`,
`buildPluginContributionToolRegistrations` (`@jini-ai/plugins/host`) and
`createHostedMcpConnectionGate` (`@jini-ai/mcp/federation/hosted`). A lookup or record that cannot be
read refuses the call.

Two places only work if the host's own callback reads the record, for example with
`lifecycle.resolveAgentPluginActivation({ workspaceRoot, pluginId, pluginScope })`:

- **contribution tools:** `isEnabled({ pluginId, pluginScope })`, which is `isActive` for executable tools;
- **MCP:** `isPluginEnabled(pluginId, { pluginScope })`. The host's `assertConnectionUsable` must pass
  `run` and `principal` on to the gate as its third argument. Connections stay shared between scopes.

The connect dependencies' `isPluginEnabled` takes `pluginScope` the same way. For guidance, pass
`pluginScope` to `resolveForEntry`'s `bindAutomaticGuidanceResolver`, and give background guide reads
their scope explicitly.

### Keeping hidden tools out of listings

The gate refuses a call. To also leave the tools out of a list, search or describe, take the ids from
`listToolIdsHiddenForScope` (`./lifecycle/host-tools`) and apply them in the catalog hook the host
already has. A plain `tools.catalog` hides nothing.

```ts
const hidden = await listToolIdsHiddenForScope({ activations: lifecycle, workspaceRoot, pluginScope, sources, descriptors: registry.list() });

// daemon host: tools.catalogFor, per run
const catalogFor = ({ registry }) => catalogOf(registry.list().filter(tool => !hidden.has(tool.id)));

// @jini-ai/registry: createScopedToolCatalog
const resolveScope = () => ({ workspaceId, principalId, allowedToolIds: new Set(permittedIds.filter(id => !hidden.has(id))) });
```

`allowedToolIds` must still hold the guidance ids the scope may read. `createScopedToolCatalog` keys its
cache on workspace, principal, `permissionVersion` and `registryRevision`, not on the ids: put the scope
and its switches into `permissionVersion`, or leave it undefined so nothing is cached.

### What a scope does not cover

`listInstalledPlugins` (the disk inventory), MCP connection provisioning and probing, Agent Skills
(`createSkillRefresher`, `registerInstalledSkillTools`), the plugin host's `listProviders`, site
capability tools and widgets ignore scopes. For linked site and assistant plugins, a scope covers the
assistant half only. Updating a plugin keeps its scope switches; uninstalling it clears them.

## Recipe-backed engineering plugins

The software-engineering core is platform-neutral. Choose react for browser React,
expo-rn for native phone apps, database for application data, operations for delivery
or recovery, and ai-engineering for AI application features. Design-taste is an
optional aesthetic layer, not the baseline UI/UX guidance.

Each ships as its own subpath, like every other bundled plugin:
`@jini-ai/agent-plugins/<name>` resolves to its `plugin.json`, and
`@jini-ai/agent-plugins/<name>/*` to its files. The `react` guide's
`@jini-ai/agent-plugins/react/*` pattern shares the prefix with this package's React
bindings (`./react/use-agent-plugins.hooks` and the other exact `./react/...` exports);
Node resolves exact export keys before patterns, so the bindings keep their targets.

From the workspace root, run `ADS_TOOLKIT_ROOT=/path/to/toolkit scripts/sync-agentic-plugins.sh`.
The script reads the toolkit ref and manifest overlays in `scripts/agent-plugins/`.
Use `--cache DIR` for existing pinned clones and `--check` to detect payload drift.
Host-owned notices, documentation and package tests are preserved.

A plugin with a host-mounted fragment declares `extensions.jini.page.html` in
`plugin.json`. The generic `registerAgentPluginPageRoutes` registrar in
`@jini-ai/http-kit/agent-plugin-pages` serves the fragment and the assets listed
in its `data-assets` attribute using the `html-fragment` readers.

The page declaration supplies the fragment entry point. To list that page in
the admin sidebar, register an admin panel for the page in the host and set
the panel's `nav` fields:

- `label` is the sidebar link text. Supply it in the display locale.
- `icon` is optional inner SVG markup for the host's 18×18 sidebar icon.
  Supply trusted markup from the host.
- `group` sets the heading for a top-level link. Omit it for the ungrouped row.
- `parentId` nests a link under a listed top-level panel. The child follows
  its parent's group and disappears from the sidebar if the parent is absent.
- `order` sorts links from lowest to highest within a group. Omitted values
  sort last, and ties keep registration order. Children sort among siblings.
- `title` sets the built-in link's title. Use `linkAttributes` for `id`,
  `className`, `data-*` and `aria-*` metadata. The shell controls `aria-current`.
- `soon` displays a badge and disables the row. Set `soonPreviewable` alongside
  `soon` to keep the badge and allow navigation to a preview.

Omit the panel's `nav` entry to keep the page reachable through its route
without a sidebar link.

### Claude Code and Codex uploads

Installation checks `plugin.json`, `.claude-plugin/plugin.json`, then `.codex-plugin/plugin.json`.
The first present manifest wins. A malformed higher priority manifest fails validation.
The installer keeps the original files, including license and notice files, and adds a portable root manifest in staging.
When necessary it adds a root `mcp.json` for provisioning. The normal size and entry limits include generated files.

| Source | Supported fields |
| --- | --- |
| [Claude Code manifest](https://github.com/anthropics/claude-plugins-official/blob/main/plugins/plugin-dev/skills/plugin-structure/references/manifest-reference.md) | `name`, `version`, `description`, `author`, `license`, `keywords`, `skills`, `mcpServers` |
| [Codex manifest](https://github.com/openai/skills/blob/main/skills/.system/plugin-creator/references/plugin-json-spec.md) | Same fields. A single path or an array works for skills and server files. |

Skill paths may name a folder containing skills or a skill folder itself. Duplicate folder names receive
`-2`, `-3` and so on in package path order. Claude also checks the default `skills/` folder.
Server declarations accept inline maps or package JSON files, with or without a wrapping
`mcpServers` key. The default is `.mcp.json`. HTTP and SSE use `url` and `headers`.
The host discovers OAuth endpoints at connection time and can use a preset `oauth.clientId`.
Client secrets in declarations are ignored and reported. Local stdio declarations carry
`command`, `args` and `env`. Installation never launches a server or runs plugin code.
The install result lists unsupported fields such as commands, agents and hooks in `warnings`.
