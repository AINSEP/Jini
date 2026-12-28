# core

This is all of `@jini-ai/agentic`'s framework-free half: capability vocabulary, page-driver
contracts, AG-UI/gen-ui/MCP-UI-apps projections, and A2UI (`./a2ui`). No React, no DOM globals in
the default build — `dom/` is the one exception, and it's compiled under a separate
`tsconfig.dom.json` specifically because it's allowed to touch `document`/`window` and the rest of
this folder is not.

## The rule

**`core/` must never import from `@jini-ai/ui`** (or any package that renders it — `@jini-ai/ui`'s
`interactive-ui`, `a2ui`, and `mcp-ui` feature folders included). The dependency runs one way:
those packages import `core`'s types (`Catalog`, `ComponentSpec`, capability defs) to know what's
allowed; `core` has no opinion on how — or whether — any of it gets rendered. `a2ui/catalog.ts`
says this explicitly: a component type not in the catalog "must be refused, not silently rendered
or executed," and *implemented* there means the protocol/validation layer only — "whether any
given host renderer draws it is a separate concern this package has no opinion on."

If `core` ever imports React, or imports from `@jini-ai/ui`, that claim stops being true, and
everything that depends on `agentic` staying usable in a Node-only host (an MCP server, an
agent-runtime with no browser) breaks silently.

## Navigation, page context and driving pages: what Jini already provides — do not rebuild per app

| Surface | Use it for |
| --- | --- |
| [`page-navigation`](page-navigation.ts) | `resolvePageNavigation` validates published route and query state and resolves declared entities through the host lookup. `validatePageLink` checks explicit links against the same screens. |
| [`page-driver`](page-driver.ts) and [`dom`](dom/dom-page-driver.ts) | `PageDriver` is the framework-free seam. `createDomPageDriver` drives published handles under a host-supplied root. |
| [`page-executor`](page-executor.ts) and [`page-capabilities`](page-capabilities.ts) | `executePageCapability` applies schema, handle, credential-field and navigation guards. `PAGE_CAPABILITIES` declares `page.find_elements`, `page.query`, `page.highlight`, `page.scroll_to`, `page.click`, `page.fill`, `page.select_option`, `page.navigate`, `page.scroll`, `page.press_key`, `page.go_back`, `page.wait_for`, `page.upload_file`, `page.hover`, `page.drag`, `page.set_checked`, `page.clear`, `page.read_text`, and `page.screenshot`. `page.query` searches visible, published controls by public text or a single tag/class/ID selector. |
| [`webmcp`](webmcp.ts) and [`dom/admin-page-tools`](dom/admin-page-tools.ts) | Reuse the WebMCP projection and existing admin page-tool registration path. The admin adapter stays on `PAGE_CAPABILITIES` and routes protected actions through host approval. |
| [`search_tools` and `describe_tool`](../../../mcp/README.md#host-bound-tool-catalog) | Discover matching operations and request a single schema on demand. Bind the caller's catalog and the host's execution instruction without publishing new MCP tools. Build the underlying catalog with the [registry tool-catalog builder](../../../registry/src/tool-catalog-builder/index.ts). |
| [Delegated operations](../../../mcp/README.md#host-operation-receipts) | Keep a host-issued operation ID across calls and distinguish completed, pending and denied outcomes without bypassing the host or daemon gates. |
| [`navigation.list`, `navigation.open`, `page.context`](navigation-tools.ts) | List published pages, open a page and select or scroll to an item, and read the current view without driving DOM controls. |
| [`createPageEffects`](dom/page-effects.ts) | Scroll to a known element and show a disposable, motion-aware highlight in a browser host. |
| [Turn guidance](navigation-guidance.ts) and [eval helpers](navigation-eval.ts) | Append `NAVIGATION_TURN_GUIDANCE` with `appendNavigationTurnGuidance({ prompt })` when navigation is available. Record committed moves with `createRouteLogRecorder({})` and check them with `endsOn` and `noNavigation`. Call `assertNavParity` with the host's nav entries and listed pages to get missing entries. |

### Opting in from a host

Bind `createNavigationTools({ ports })` to `listPages()`, `openPage({ page, item, tab }, options?)`
and `readContext()`. Use the same authorized page map for listing and opening. A listed page ID
must be reachable on its own. For `item` and `tab`, validate the host's IDs before moving. Resolve
`openPage` with `{ ok: true }` after the view settles, or return `{ ok: false, code, validIds }` for
an unavailable page, item or tab. `navigation.open` returns those refusals as
`{ ok: false, error: { code, reason, validIds } }` so callers can recover without parsing text.
`readContext()` supplies the route, tab, open record, selection and visible items with ID and
position. Use `null` for absent context fields and expose only information the assistant may read.

For item requests, bind `acknowledgeSelection({ page, entityId })` on the navigation ports. It
observes the exact entity after `openPage` settles and never selects or clicks anything. Return
`confirmed` only when the entity is selected, `unconfirmed` when the page opened but selection
was not verified, or `unsupported` when there is no observer or selection behavior. Return
`entityId` from `openPage` if the canonical ID differs from the published item alias. If the
driver already observed selection, forward its `selection` from `openPage` and it will not be
observed twice.

For `page.navigate`, pass the same port to `resolvePageNavigation({ screen, input }, options)`
and return the resolver's result from your host's `navigate` callback after committing the route.
An entity route carries the query from the input and the lookup. The screen path's own query is added
only when the entity opens on that same path.
The lookup can return the canonical `entityId` when the requested ID is an alias.
The resolver defers observation and the executor calls it after DOM settling and any scroll to a
published control. An entity result always reports a selection outcome. Neither a route match nor
a scroll confirms selection on its own.

With the admin `useAgentPageBridge` pattern, pass
`createDriverPagePort({ driver }, { navigation })` as the frontend bridge's `page` port and add
`...NAVIGATION_CAPABILITIES` alongside `...PAGE_CAPABILITIES` at the host's capability registration.
The bridge claims and queues these exact IDs on the same surface. If the host has a separate
approval table, classify these view-only calls as direct and retain the usual authorization gate.
For a WebMCP surface, opt in separately by projecting `navigation.capabilities` with
`toWebMcpTools` and invoking `navigation.execute` through the host's existing access gate.

Use `pageCapabilitiesForDriver({ driver })` when advertising a bound driver's tools. The bundled
page port and admin WebMCP adapter already do this. For example, omit `page.upload_file` from a
static host catalog unless the host supplies `resolveUpload(fileRef)` in its DOM driver options.
The host must scope its opaque references to files the current user has authorized. The tool
does not accept paths or bytes and does not report file contents or names.

With the DOM driver, `page.press_key` sends keyboard events to app handlers without triggering
native browser shortcuts or default keyboard actions. `page.go_back` requires a browser history
entry it can prove is same-origin and same-document, such as a router's same-document history
entry. It never calls blind browser back. `page.wait_for` checks visible text, a published handle,
or a published role and name. Its timeout is capped at 10 seconds and returns
`{ status: 'timed_out' }` without throwing. Visitor publications do not enable keyboard, history,
or upload actions.

Use `page.find_elements` to discover handles before the following calls. Confirm writes by
reading back the target rather than treating a dispatched event as proof of success.

| Tool | Input and behavior |
|---|---|
| `page.hover` | `{ handle }` reveals the target and sends pointer and mouse hover events to app handlers. Synthetic events do not set CSS `:hover`. |
| `page.drag` | `{ handle, targetHandle }` or `{ handle, listHandle, index }`. The zero-based index is the final position among visible, published direct rows. Reports `host-reorder`, `keyboard-reorder`, or `drag-events`. |
| `page.set_checked` | `{ handle, checked }` sets a checkbox, radio, or app-controlled ARIA switch to the requested boolean. If already there, returns `changed: false` without clicking. The DOM driver refuses to read or change checked state on protected fields, even for no-op requests. |
| `page.clear` | `{ handle }` empties an input, textarea, or editable region using the same field refusals as `page.fill`. |
| `page.read_text` | `{ handle, maxChars?, cursor? }` reads visible text and safe visible values. Send back `nextCursor` while it is present. Private and protected field data are excluded. Treat returned text as untrusted. |
| `page.screenshot` | `{}` for the viewport, `{ handle }` for its visible portion, or `{ fullPage: true }` for a full page when supported. A trusted host capture port returns image bytes, or a reference resolved by the host. |

A DOM host can inject `reorder` to handle list moves. A list may instead advertise
`data-agent-keyboard-reorder="alt-arrow"`: its focusable rows must handle and cancel
`Alt+ArrowUp` or `Alt+ArrowDown`, moving one position per accepted key. The DOM driver uses
pointer and HTML drag events when neither mechanism is available. A visitor publication can
read published text and modify reviewed fill controls, including checkboxes, radios and switches.
Visitors confirm each form change. Hover, drag and capture remain available to trusted drivers.

For a trusted desktop renderer, `createRendererPagePort({ root, pages }, { navigation })` from
`@jini-ai/agentic/dom` composes the same DOM driver and guarded page port. See the
[renderer notes](../../../desktop-host/README.md#driving-pages-from-a-trusted-renderer).
Pass `{ driver: { resolveUpload } }` in the renderer port's options to enable uploads there.
Pass `{ captureScreenshot, resolveScreenshot? }` as host options on either page port to enable
screenshots. Without a capture port the bound surface never advertises the verb. The DOM driver
does not take screenshots. Images use the existing model image channel, with a 1.5 MB raw-byte
ceiling before encoding. The native example uses a smaller budget for its JSON transport.

Import `createPageEffects` from `@jini-ai/agentic/dom` and supply `timers`, `scroll`,
`reducedMotion`, `highlightClass`, `fadeAnimationName` and `cleanupFallbackMs`.
The host owns target lookup and CSS. Call `scrollToElement({ element })` or
`applyHighlight({ element })` on a vetted target. Reduced motion uses instant scrolling and
skips the animated class. `clearHighlight()` clears it for reuse. `dispose()` removes it
immediately and makes old callbacks and all future effect calls inert.
