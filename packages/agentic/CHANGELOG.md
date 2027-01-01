## 0.7.70

- Correct the page discovery imports, registry writer, plugin namespace and loopback receiver options in the package examples.

- Reuse visible text and ancestor style checks within each discovery pass.

## 0.7.66

- Updating a GitHub skill keeps the old folder when it differed from what was installed, outside the loaded skills, and returns its path as `previousCopy` (tool result and admin route).

- Skills installed from GitHub can be checked for updates and updated. `checkSkillUpdate` reports the folder's newest commit, the changes file by file with a text diff, and whether the installed copy was edited; `applySkillUpdate` replaces the copy only with the checked commit and puts it back if anything fails. `SkillFilesystemPort` gains an optional `readdir`, which updating needs.

- Adds the `skills_check_update` and `skills_update` assistant tools and the `GET`/`POST` `skills/:toolId/update` admin routes.

## 0.7.65

- Drop dependencies no shipped code imports: `zod` from agentic.

## 0.7.63

- Copied error details now say when the error happened.

  - An assistant answer failure records `time` on its failure event and keeps it through save and reload. Older saved failures show no time.
  - Sign-in (`LoginDependencies`) accepts `redactionOptions` for the host's versions and redaction rules.
  - Skills, publish, owner recovery and media picker notices are stamped when the error is caught. Hosts that wrap `describeFailure` must forward the new `time` argument.
  - New optional `now` clock inputs let a host or test fix the time.

## 0.7.58

- Add an opt-in browser reader for bounded page context from explicitly published page regions and dialogs.

- Route navigation is no longer limited to 20 calls per run by default. Hosts can set `maxNavigations`.

- A refused entity navigation now names the screen, the entity type asked for, the types the screen opens and what to do next.

- Browser tool and plugin file errors no longer show an all-zero error reference when no incident was recorded.

- Edit saved chart metadata and adapt an existing chart store in place with revision-checked undo that preserves chart IDs, exact specs and host links.

## 0.7.50

- `resolvePageNavigation` no longer adds the screen path's own query string (such as `?tab=`) to an entity route on a different path. It is still kept when the entity opens on the screen's own path, and when opening the screen itself. A host that relied on the old behaviour must return those values from its entity lookup's `query` (and list them in `allowedQueryParams`).

- Allow chart columns to declare date, currency, percent, or plain number meanings and how missing data is drawn. These meanings format axes, tooltips, and table values consistently.

## 0.7.49

- Allow the visitor assistant to set published checkboxes, radio buttons and switches with the same confirmation as a text field edit.

- Register saved-chart tools when a host omits optional search and replacement capabilities.

- Allow participating chart stores to replace data at the current revision and search words across chart titles and metadata.

- Let hosts accept additional skill notice files and report selected metadata and requested tools during installation.

- A visitor page tool now refuses a published element when clicking it would also activate a control around it, such as the checkbox an enclosing label belongs to.

- A visitor `page.click` now refuses checkboxes, radios and switches, including through their labels, and names `page.set_checked`, which asks for confirmation. Drivers without a publication are unchanged.

- A visitor `page.set_checked` now refuses to select a radio when doing so would clear a checked radio that the page did not publish for filling.

## 0.7.48

- Route one-shot render receipts separately from interactive surface answers.

- Sanitize and shorten table fallback details and keep only short renderer error codes.

- A rendered visual is reported as drawn only when the renderer says so. Silence is no longer success.

  - The one-shot render tool now returns `renderStatus`: `drawn` or `table` (both `rendered: true`), `failed` (`rendered: false`), or `unconfirmed` as `{ delivered: true, renderStatus: 'unconfirmed' }` with no `rendered` field. The `confirmation` field is gone.
  - A surface asks for a receipt with `surfaceProperties.renderReceipt`; `A2uiSurfaceCard` answers with the reserved action `jini.surfaceMounted`. Surface content may not use that name.

  What hosts must change:

  - Branch on `renderStatus` instead of `!rendered`, which is also true for `unconfirmed`.
  - Bind `ChartDrawReportContext.Provider` (`@jini-ai/ui/charts/react`) as `surfaces.interactiveUi.DrawReportProvider` for `@jini-ai/chat`. Without it, a surface with registry components such as charts stays `unconfirmed`, because the card cannot tell a drawn chart from its data table.
  - Deliver the `jini.surfaceMounted` action to the actions route. Never turn it into a chat message.
  - A custom surface renderer stays `unconfirmed` until it sends the receipt (`buildRenderReceiptMessage`).

## 0.7.47

- The one-shot render tool's result now says that a visual was sent but not confirmed as drawn, so a reply does not claim a chart the user may only see as a table.

## 0.7.20

- Align the package version with the 0.7.20 release. No API changes.

## 0.7.16

- Adds agent navigation over the host route table and clearer tool-routing hints.

## 0.7.15

- The `token` and `routing` credential guards match whole name segments, so names like `tokenCount` are no longer denied.

## 0.7.19

- Reject unclassified visitor actions even when the target element is published.

- The package installs `@jini-ai/protocol` for its public render adapter types. Host React remains optional.

## 0.7.44

- `page.read_text` keeps line breaks, tabs and runs of spaces in field and editor values, so reading a document and filling it back no longer flattens it. Bidirectional, zero-width and other control characters are still removed.

- Restore everyday vocabulary on the tool definitions used at runtime.

- Add shared hover, drag/reorder, checked-state, clear, and paginated visible-text page tools. Trusted desktop hosts can opt into size-capped screenshots delivered as model image blocks.

- Report confirmed, unconfirmed or unsupported entity selection via a host's post-render acknowledgement.
- Export motion-aware browser scroll and highlight effects with injected timers and immediate disposal.
- Add opt-in navigation and page context tools, turn guidance, route eval and parity helpers, and a guarded desktop-renderer page port.
- Add shared web and desktop page tools for scrolling, keyboard events, safe app history, bounded visibility waits, and opt-in uploads from opaque host-issued file references.

## 0.7.6

### Changes

- Add tool variant metadata and projections for page tools, with typed refusals for browser dispatch.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add reusable skill installation services, page WebMCP tools, and an A2UI render exchange.
- Use a neutral skill install-state filename and send lifecycle failures through host reporters.

## 0.7.2

## 0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [8fe045b]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0
  - @jini-ai/protocol@0.7.0

## 0.6.23

- Security hardening.

# @jini-ai/agentic

## 0.6.19

- Export `@jini-ai/agentic/core/handle` so render workers can use the existing handle helpers without loading the core barrel.

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.13

## 0.6.12

## 0.6.11

## 0.6.10

### Patch Changes

- 28c6d3d: Close seven correctness/safety findings in `@jini-ai/agentic`, each reproduced by a failing test
  before it was fixed. Two of them change a public shape: `FieldDescriptor.accessibleLabel`
  (`string`) becomes `FieldDescriptor.accessibleLabels` (`readonly string[]`), and
  `RenderNodeStatus` gains a `'truncated'` member.

  **A page could hide a sensitive field from the read guard, three different ways.** The DOM driver
  resolved a field's visible naming from `aria-label`, `placeholder` and any associated `<label>` —
  and handed the guard only whichever resolved _first_. So the page, not the guard, chose which of
  its own labels was judged: `<label for=f>Card number</label><input id=f name=field_47
placeholder="Enter value">` reached `findFieldReadRefusal` as the single label "Enter value", and
  `page.find_elements({withState:true})` reported the card number in full. `accessibleLabels` now
  carries every source (de-duplicated), and the guard matches each one separately rather than
  concatenating them — a join would let two innocuous labels form a trigger word across their
  boundary ("Address" + "Snapshot" squashes to "addresssnapshot", which contains "ssn"). Two related
  holes closed with it: `describeState` builds a `<select>`'s descriptor by hand and was passing no
  labels at all, so a `<select aria-label="Card number">` was never judged either; and a
  `contenteditable` region's text — which _is_ the field's value, not page chrome — was reported
  verbatim through both channels that carry element text, so `<div contenteditable
name="password">hunter2</div>` returned `label: "hunter2"` from `find_elements` and
  `state.text: "hunter2"` from the state projection. A driver now reports `textIsValue` for such a
  region and `projectElementState` gates that text with the same refusal it applies to `value`
  (reporting `textWithheld`, so a caller reads "withheld" rather than "blank"); the label fallback no
  longer uses an editable region's live content at all.

  **A disabled dropdown was still writable.** `selectOption` filtered out disabled `<option>`s and
  never checked the control itself, so a `<select disabled>` — and a `<select>` inside a `<fieldset
disabled>`, which `:disabled` covers and the `.disabled` IDL property does not — was written to
  happily, with the executor then reporting `targetChanged: true` because the value really had
  changed. It now refuses before even looking up the option, so the refusal cannot depend on the
  caller naming a real one (and cannot enumerate a disabled control's options back at it).

  **Two A2UI schema fields the spec marks required were optional in practice.**
  `updateDataModel.value` and `functionResponse.value` were declared `z.unknown()`, and in Zod 3 a
  key whose schema accepts `undefined` is satisfied by the key being absent entirely
  (`z.unknown().isOptional() === true`). `{updateDataModel: {surfaceId: "s1"}}` therefore parsed
  clean and replaced that surface's _entire data model_ with `undefined` — silently, with no error
  message and no way for the agent to learn it had happened. Presence is now asserted on the object
  (`'value' in body`, so `null`/`false`/`0`/`""` remain legal content), and the interpreter encodes a
  `void` function's return as `null` rather than omitting it, since JSON has no `undefined` and the
  omitted form was a message this package's own parser correctly refuses.

  **`resolve.ts`'s documented "never throws" invariant was false on two paths.** `isDataBinding`
  checked only that a `path` key existed, not that it was a string — and `FunctionCall.args` accepts
  a plain object, so an agent could send `{path: 7}`, pass wire validation, get classified as a
  binding, and throw `path.startsWith is not a function` straight out of `applyAgentMessage`. And a
  catalog function's `impl` is host code handed agent-authored arguments with no schema between them,
  so an entirely ordinary implementation (`args.name.toUpperCase()`) threw the moment an agent sent a
  number. Both are now resolution failures like any other; the second is tagged `FUNCTION_THREW`.

  **JSON Pointer traversed and could reshape prototypes.** `token in record` answered `true` for
  everything `Object.prototype` contributes, so `getAtPointer({}, "/constructor")` resolved the
  `Object` constructor as if the data model contained it; and `record[token] = value` fires the
  inherited `__proto__` accessor-setter rather than defining a key, so `{"path": "/__proto__"}`
  reshaped the object being built instead of writing to it. (Narrower than classic prototype
  pollution — the shallow-copy discipline meant only that one object was affected, never the global
  `Object.prototype` — but a pointer must address the document.) Reads now use
  `hasOwnProperty`; writes use `Object.defineProperty`, so the key RFC 6901 named is the key created.

  **Untrusted A2UI trees could exhaust the renderer.** `flattenRenderTree` was plain recursion with
  no depth bound: a straight component chain — legal, acyclic, and small on the wire — died with
  `RangeError: Maximum call stack size exceeded` somewhere past 6,000 links. The walk is now
  iterative, with the ancestor set maintained by push/pop along the current path instead of copied
  per node (which also removes its quadratic set-copying cost). Separately, the cycle check bounds
  repetition along one path but never bounded the tree's _size_: 24 components each naming the next
  one twice expanded to 16,777,215 render nodes in ~15 seconds. A `MAX_RENDER_NODES` (50,000) ceiling
  now cuts that off with a `'truncated'` marker node, reported the same way `missing` and `cycle`
  already make their degradations visible rather than silent.

  **The attacker-facing JSON-RPC guard accepted malformed messages.** `isJsonRpcMessage` returned
  `true` for any object with a string `method`, without reading `params` at all
  (`{method:'tools/call', params:'nope'}` reached dispatch) and without keeping JSON-RPC 2.0's four
  mutually exclusive shapes apart — a message carrying both `method` and `result` passed as a
  request, and one carrying both `result` and `error` passed as a response, which §5 forbids in as
  many words. `error` was accepted as any value at all, `error: "boom"` included. All three are now
  checked, arrays (batches, which this transport does not do) are rejected, and a non-string `method`
  is refused outright rather than falling through to be reinterpreted as a response.

  Two smaller fixes alongside: `createAgUiToolResult` no longer violates its own `content: string`
  contract — `JSON.stringify` throws for a BigInt or circular output and returns `undefined` for a
  function or symbol, so both now become a result the agent can actually read. And
  `DomPageDriver.navigate` looks its page up with `hasOwnProperty` instead of a bare index, which had
  made `navigate("constructor")` call a function the host never published and report a navigation
  that never happened.

- 9098d22: Keep core site-guide cards authoritative, reject colliding plugin topic ids, and defer domain facts until explain.
- f79301c: Add injected skill-source fetching and provenance validation with normalized URL input.
  Hosts supply fetchSource and validateSource; upload/ZIP and prepare/commit behavior is unchanged.
  Keep githubUrl input and fetchGitHubSkill as deprecated compatibility APIs, including legacy
  fetching when no source provider is supplied. Normalized url input requires a source provider.

## 0.4.5 — 2026-10-22

- 2026-10-22: Complexity refactors with characterization pins, coverage.

## 0.4.3

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.4.2).

## 0.4.2 — 2026-10-06

- `@jini-ai/agentic/a2ui`: `A2UI_DISPLAY_ONLY_PROPERTY` (`"displayOnly"` on `createSurface.surfaceProperties`) plus `displayOnlySurfaceIdOf` and `a2uiSurfaceIdOf` readers.

## 0.4.1 — 2026-10-04

- `createAnnotatedActionsScript` registers a published page's annotated actions with WebMCP.
- Internal `@jini-ai/*` dependencies are caret ranges (`workspace:^`) instead of exact pins, so a host on a newer patch resolves a single copy without an override.

## 0.4.0 — 2026-10-02

### BREAKING

- Primitive ports converge into core; installation modules use concept paths and page-capability descriptions use host-neutral messages.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## Unreleased — shared clocks and neutral navigation

### BREAKING

- Remove GenUiClockPort and A2uiClockPort; gen-ui/A2UI factories accept core Clock.nowMs(). A2UI sequence IDs and explicit per-event now callbacks retain their contracts.

### Changed

- Export defaultAgenticMessages with a neutral navigation description; hosts replace existing capability descriptor copy before projection.
- Skill validation/live-registration/layout tests now live under the behavior-named install test directory. The process supplement lives outside the published package; layout rationale remains in its JSDoc.

## Unreleased

### Integration of extracted APIs

- Complete `./skills/install` and `./skills/install/node` exports and Node runtime metadata. Reconcile shared layout/filesystem/archive/YAML contracts, expose layout and live-registration helpers, and provide `createSkillFetchAdapter` for explicitly supplied native fetch. This completes the previously pending subpath export work described below.
- Include supplemental validation, explicit layout, live-registration and package-neutrality contracts from the extraction jobs, plus package-surface and native-fetch adapter integration tests. The filesystem factory is available from both Node skill entries; universal root/core exports stay independent of Node modules.
- **BREAKING:** Public agent-control, DOM, MCP-UI, GenUI and A2UI functions, constructors and ports take required and optional argument objects. Encoder/interpreter factories require clock/ID ports; model-context detection requires a host-candidate port. Skill HTTP calls now use `fetch({ url }, requestOptions)`, and `SkillInputError` takes `{ message }` with optional `{ cause }`. Export names and wire formats remain intact. See `API.md` for migration examples; consumer rewiring and verification remain pending.

- Add bounded skill installation/state, GitHub import, streaming archive ports and live registration under `skills/install`, with required host layout and dependencies. Add a separate Node filesystem adapter. Subpath exports pending coordinator edit; verification not run (owner directive).

## 0.1.2

### Patch Changes

- Add top-level `main`/`types` fields alongside the existing `exports` map. A consumer on
  TypeScript's classic `moduleResolution: "node"` (node10) — which ignores `package.json#exports`
  entirely — could not resolve this package's types at all (`TS2307: Cannot find module`) even
  after the previous exports-map fix restored `require()` at runtime; type resolution and runtime
  resolution are separate algorithms. Verified against a real external consumer (whose
  tsconfig uses this legacy resolution mode): adding these two fields, with its tsconfig completely
  unchanged, made the error disappear. Also fixes absolute-path `require()` (distinct from a bare
  specifier, which already worked) for the same reason — `main` was previously absent.

  Purely additive: every modern resolver (Node's own runtime `exports` resolution, TypeScript's
  `bundler`/`node16`/`nodenext`) prefers `exports` over `main`/`types` when both are present, so
  this changes nothing for a consumer already on a modern resolver.

- Updated dependencies
  - @jini-ai/protocol@0.1.2

## 0.1.1

### Patch Changes

- Add a `"default"` export condition to every published package's `exports` map — every one of
  them lacked it, which meant `require()` failed with `ERR_PACKAGE_PATH_NOT_EXPORTED` for any
  CommonJS consumer (found via a real external integration attempt; Node needs `require(esm)`
  support, i.e. Node >=22.12, for this to resolve).

  `@jini-ai/agent-runtime`:

  - **New**: `RuntimeBuildOptions.permissionMode` (`'bypass' | 'restricted'`) lets a caller opt a
    run OUT of the auto-approve-every-permission-prompt flag every def with one
    (`bypassPermissions` / `--yolo` / `--dangerously-skip-permissions`) previously pushed
    unconditionally, with no way to turn it off. Omitting it keeps today's default (bypass)
    behavior unchanged.
  - **New**: `ClaudeStreamEvent`, `CopilotStreamEvent`, and `QoderEvent` are now real exported
    discriminated unions instead of `Record<string, unknown>` — a real external consumer guessed a
    nonexistent field name (`event.text` instead of the actual `event.delta`) against the old
    untyped sink and silently lost every streamed token with no compile or runtime error.
  - Fixed a doc/implementation mismatch in `claude-stream.ts`: the module doc claimed `tool_result`
    events carry `{ tool_use_id, content, is_error }`; the actual emitted shape is
    `{ toolUseId, content, isError }`.

  `@jini-ai/daemon`: `AgentExecutorRunInput.permissionMode` forwards the new
  `RuntimeBuildOptions.permissionMode` through to `buildArgs`, so a host can actually reach the new
  opt-out from the daemon's real run-input surface, not just from `@jini-ai/agent-runtime` in
  isolation.

  `@jini-ai/agentic`: `setAtPointer` no longer throws on a malformed (e.g. missing leading `/`)
  `updateDataModel` path — degrades to a no-op like its sibling `getAtPointer`, matching this
  package's own "a bad binding must not crash the renderer" contract. That path is agent-authored
  wire data with no error boundary above it in any host, so the uncaught throw could unmount an
  entire chat UI from ~40 bytes of malformed input.

  `@jini-ai/chat-react`: a local (client-resolved) A2UI button action is no longer a silent no-op —
  `A2uiSurfaceCard` now surfaces the resolved value. New `ExtEventErrorBoundary` confines a
  `kind: 'ext'` event group's renderer to its own card instead of letting a render/effect-phase
  throw from agent-controlled content unmount the whole chat root (there was no error boundary
  anywhere in this package or its hosts before this).

- Updated dependencies
  - @jini-ai/protocol@0.1.1
