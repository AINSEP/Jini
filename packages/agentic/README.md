# @jini-ai/agentic

The framework-free half of agent control: everything an outside caller needs to drive a Jini
frontend, with no React, no DOM, and no transport baked in. Defines the capability vocabulary
(what a page may be asked to do), the `data-agent-*` markup convention a component uses to publish
itself, projections of that vocabulary onto WebMCP and genuine AG-UI, Jini's own six-event
run-stream protocol ("GenUI" — not AG-UI, despite the historical directory name), and a separate,
zero-DOM implementation of the real A2UI ("Agent-to-UI") wire protocol. A framework binding (this
repo's own `@jini-ai/chat-react`, or a future Vue/Svelte sibling) imports from here and adds only
the DOM/transport wiring its framework needs; a server-side host (an HTTP route table, an MCP
stdio server) imports the same manifests, so client and server can never drift apart.

## Install

```sh
npm install @jini-ai/agentic
```

`@jini-ai/protocol` and `zod` are regular dependencies. React is an optional peer for the React subpaths. The `./dom` entry
point additionally needs a real DOM (browser or jsdom) at runtime — see Entry points below.

## What you get

- **Capability vocabulary** — `CapabilityDef`/`CapabilityInputSchema`/`CapabilityRisk`
  (`'read' | 'write'`)/`CapabilitySurface` (`'session' | 'server'`),
  `findCapabilityInputError` (validates caller input against a capability's declared schema).
- **The generic page-capability manifest** — `PAGE_CAPABILITIES` (`page.find_elements`,
  `page.click`, `page.hover`, `page.drag`, `page.set_checked`, `page.clear`, `page.read_text`,
  `page.screenshot`, and [the other page tools](src/core/README.md) — every verb
  addresses a published `data-agent-element` handle, never a caller-supplied selector or script.
  Viewport operations may omit the handle. Screenshots require an opt-in native capture port), `PageDriver`/`FindElementsFilter`, and
  `executePageCapability({ driver, capabilityId, input })` to run one.
- **The `data-agent-*` markup convention** — `agentHandle({ handle: 'save' }, { role, label, page })` returns
  spreadable attribute props (pure data, works with React/Vue/Svelte/anything); plus the
  attribute-name constants, `AGENT_ELEMENT_ROLES`, `isValidElementHandle`, and
  `resolveHandleSelector` for a driver to resolve a handle back to a DOM node.
- **Field guards** — `findFieldFillRefusal`/`findFieldReadRefusal`, the refusals that must hold everywhere a capability writes to or reads from a form field.
- **WebMCP projection** — `toWebMcpTool`/`toWebMcpTools`.
- **MCP-UI apps wire helpers** — `MCP_UI_VIEW_METHODS`/`MCP_UI_HOST_NOTIFICATIONS`/
  `MCP_UI_HOST_REQUESTS`, `JINI_PAGE_ACTION_METHOD`, `isJsonRpcRequest`/`createJsonRpcRequest`/
  `createJsonRpcResult`/`createJsonRpcError`/`createPageActionRequest`.

## Usage

For this browser example, install `@jini-ai/core` alongside `@jini-ai/agentic` for the handle attributes.

```ts
import { PAGE_CAPABILITIES, executePageCapability } from '@jini-ai/agentic';
import { createDomPageDriver } from '@jini-ai/agentic/dom';
import { agentHandle } from '@jini-ai/core/agent-handles';

const button = document.createElement('button');
button.textContent = 'Save';
const attributes = agentHandle({ handle: 'save' }, { role: 'button', label: 'Save changes' });
for (const [name, value] of Object.entries(attributes)) button.setAttribute(name, value);
document.body.append(button);
const driver = createDomPageDriver({ root: document.body, pages: {} });

const elements = await executePageCapability({ driver, capabilityId: 'page.find_elements', input: { role: 'button' } });
console.log(PAGE_CAPABILITIES.map((c) => c.id)); // every verb an outside caller may invoke
```

All public functions and ports take a required argument object, followed by an optional settings
object. For example, `driver.fill({ handle, text })` and
`driver.selectOption({ handle, option }, { selected: false })`. A method with no required values
receives `{}`, such as `driver.findElements({}, { role: 'button' })`.

`createGenUiEncoder({ clock })` requires a `clock.nowMs()` port; encode with
`encoder.encode({ event, runId }, { seq })`. `createA2uiInterpreter({ catalog, clock, ids })`
requires `clock.nowMs()` and `ids.next({})` ports. WebMCP projection receives an execution port as
`toWebMcpTool({ capability, execute }, options)`, calling `execute({ id, args })`.
`getAgentModelContext({ host })` reads `host.candidates({})` in host-defined priority order and
returns an argument-object adapter to the first installed native WebMCP surface. A browser host
can return `[document.modelContext, navigator.modelContext]` from that port.

## Give the agent a live app map

Create the map from the same route table and public tool descriptors you serve to the run.
This host module can also be loaded by the drift checker.

```ts
import { checkAppMap, createAppMap, createSiteGuide } from '@jini-ai/agentic/core';
import { listRoutes, toolRegistry, facts, authorize } from './host-ports.js';

const ports = {
  nav: { list: listRoutes }, // { id, path, title, parentId? }
  tools: { list: () => toolRegistry.list({}).map(descriptor => ({
    name: descriptor.id, description: descriptor.description, inputSchema: descriptor.inputSchema,
  })) },
};
const options = {
  prose: { pages: { reports: 'Review and export activity reports.' } },
  pageTools: { reports: ['reports.export'] },
};
export const guide = createSiteGuide({ facts, authorize, appMap: createAppMap(ports, options) });
export default () => checkAppMap(ports, options);
```

Use caller-visible registries and delegate the host's `site_guide` handler to
`guide.run({ ...input, caller })`. Agents call `overview` before acting, then `explain`
with the relevant topic ID to get tool schemas. Set `prose.tools` by tool name when a tool
needs extra guidance. Descriptors can supply `routeIds` directly alongside any `pageTools` bindings.
Run `jini-check-app-map ./dist/guide.js` from `@jini-ai/cli`. Add `--strict` to fail CI on drift.

## Skill installation

Remote preparation uses `githubUrl` and the injected `fetch` transport, with pinned GitHub
provenance. Upload and ZIP inputs use the same file validator. Standalone `prepareSkillInstall`
writes nothing; the installer's `commitSkillInstall` writes the exact prepared bytes without
fetching again. Site adapters report completed changes through their host lifecycle port.

## Entry points

| subpath | what's behind it | extra dep it pulls in |
|---|---|---|
| `.` | Capability vocabulary, `PAGE_CAPABILITIES`, `data-agent-*` markup helpers, WebMCP/AG-UI projections, GenUI protocol, MCP-UI wire helpers. Zero DOM, zero transport. | none beyond `@jini-ai/protocol`, `zod` |
| `./core` | The same framework-free agent-control surface as the root. | none |
| `./dom` | `createDomPageDriver`/`currentAgentPage` — the one `PageDriver` that reads and writes a real DOM subtree, compiled under its own DOM-lib `tsconfig`. Also WebMCP feature detection (`getAgentModelContext`). `@jini-ai/chat-react` is its one in-repo consumer. | a real DOM (browser or jsdom) |
| `./skills/install` | Bounded bundle validation, source/archive import, installation/state, explicit layout and live-registration factories. | Node runtime; injected filesystem, YAML, archive, source, IDs and tool-source ports |
| `./skills/install/node` | `createNodeSkillFilesystem({})`, a bounded no-follow filesystem adapter. | Node runtime |
| `./skills/tools` | `loadInstalledSkillToolSources`, `buildSkillToolRegistrations`, `skillToolDerivedRisk`: installed skills as one tool each, with host-injected frontmatter reader, file reader, enable check and report. | Node runtime; requires `@jini-ai/core` |

## What's swappable

`PageDriver` is the seam: `executePageCapability` and every `page.*` verb work against whatever
implementation you hand them — `createDomPageDriver` from `./dom` is the shipped one, but a
non-DOM host (a native app, a canvas-based renderer) can implement `PageDriver` itself.
`toWebMcpTool`'s `execute` callback and `WebMcpRegisterToolOptions` (`signal`, `exposedTo`) are
likewise caller-supplied. Fixed: `PAGE_CAPABILITIES`' verb list and schemas, the `data-agent-*`
attribute names, and the wire shapes of both the GenUI and A2UI protocols.

## Wiring

- **Published-page manifest gates** (`@jini-ai/agentic/core`'s `acceptsPublishedPageInput`,
  `pageActionPublishedForTarget`, `findPublishedPageElement`, `publishedPageActionNeedsConfirmation`,
  `summarizePageTargets`): an untrusted-caller page executor (e.g. a public-site visitor surface)
  passes the server-issued `publication` it already holds plus the capability/input of each call;
  nothing else is injected. The host keeps its own target resolution (slug-to-path, route checks,
  publication freshness) and its capability list; Jini owns action-class eligibility, input
  acceptance, forced confirmation and the bounded, label-normalized target summary.
- **`page.navigate` refusal wording** (`@jini-ai/agentic/core`'s `withPageNavigateErrorRewrap`):
  a host whose own vocabulary collides with the executor's "is not a published page" refusal
  wraps its frontend tool registrations as
  `withPageNavigateErrorRewrap({ registrations, describeRefusal })` before registering them. The
  host injects `describeRefusal({ page, availableScreens })`, returning its own wording (for
  example, pointing at the host's content-search tool); only the `page.navigate` registration is
  rewrapped, and every other error passes through as the same object.
- **Multi-turn A2UI tools** (`@jini-ai/agentic/render-surface`'s `withA2uiExchange`,
  `a2uiActionOf`, `validatedA2uiMessage`): a host tool handler passes its surface exchange store,
  the executor's `emitSurface`, its own tool id, the principal id and the run's abort `signal`, plus
  a `run({ surfaceId, emit, receive })` that scripts the turns; outgoing messages are validated and
  labelled with the tool id, and the exchange closes on abort and on every return. The host keeps
  its component trees, catalog id and model-facing result copy.

## Runtime

`jini.runtime: "universal"` for `.`; `./dom` is `"browser"` (needs a real or jsdom
DOM at runtime — see Entry points above).
ESM only — ships `"type": "module"` with no CommonJS `require` build.

The two skill entries are `node` runtime entries. They use Node paths and byte buffers and are
kept out of the universal root/core barrels. Every storage root, workspace-directory segment,
state filename and tool-ID mapping is supplied by the host. The installer never executes scripts.
Wrap an explicitly supplied native fetch with `createSkillFetchAdapter({ fetch })`, or implement
`SkillFetchPort` as `fetch({ url }, requestOptions)`. YAML and ZIP parsing remain injected ports;
this package adds no parser dependency. See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/agentic/API.md) for construction and migration.

## Provenance

See the archived provenance ledger for per-file provenance, the AG-UI/GenUI naming history, and
the A2UI spec-parity gap list. Apache-2.0, inherited from Open Design — see the repo `NOTICE`.

The navigation descriptor contains its neutral description. Hosts replace copy through the existing `CapabilityDef.description` before projecting model tools;
IDs, schemas and capability policy remain intact. Both UI interpreters accept core `Clock`.

### Skill registry publishing

`createSkillInstaller` stages validated skill files and renames them into the
workspace by default. For a registry-backed install, pass the preparation ports
(`archiveReader`, `yamlReader`, `toolId`, and any remote source ports) and a
`publish` callback in the second argument.

```ts
const installer = createSkillInstaller(
  { archiveReader, yamlReader, toolId, sourceCatalog },
  {
    checkCompatibility: ({ workspaceId, prepared }) =>
      policy.allows(workspaceId, prepared),
    publish: async (installed) => registry.insert(installed),
  },
);
await installer.installSkill({ workspaceId, url });
```

The optional `sourceCatalog` pairs `fetchSource` with `validateSource` and takes
precedence over the individual remote source ports. `checkCompatibility` runs
before either persistence path for direct installs and prepared commits.
Returning `false` or throwing rejects the install.

The publisher receives the workspace ID, managed skill metadata, and validated
file bytes. The installer awaits publication before returning the metadata or
calling `onChanged`. The registry owns atomic persistence and duplicate
handling. With only preparation ports, the installer exposes prepare, commit,
and direct install. Supply the workspace ports to retain the existing
filesystem-backed list, enable, and uninstall methods.
