# Todo

Lightweight cross-cutting backlog — not the formal ledger (that's
`ADS-memory/reports/jini-port/extraction-plan.md` §8 for engine port tasks, and
`ADS-memory/reports/jini-port/refactor-roadmap.md` for status). This file is for things
worth remembering that don't fit neatly into either, including items that
live in Open Design's own repo rather than Jini's.

## In flight

- **Keyed serialization duplication.** `packages/sidecar/src/supervision/keyed-serializer.ts`
  and `packages/cms/src/media/transform-lock.ts:33` both own per-key promise chaining.
  Retain current behavior in this extraction; assess consolidation as a separate change.

- **`features/html-viewer/` extraction** — dispatched 2026-07-18, fires
  09:20 UTC (2:20 AM PDT), branch `feature/jini-ui-html-viewer`. See details
  below; this entry stays until the branch is verified (not just
  self-reported) as actually done. Also folds in the audit-report lessons
  from PR #5228 and tonight's `port/source-config-list-resource-dashboard`
  failure (false i18n claims, unfulfilled port contracts, silently swallowed
  errors, per-file-vs-full-package coverage confusion, undetected duplicate
  primitives) as explicit things not to repeat.

## Unaudited / untested — complexity sweep, 2026-08-06

Everything below is a **known gap in verification**, not a known-good area. Source:
the two Opus 5 audits of the uncommitted complexity sweep on
`refactor/jini-admin-extraction` (handoff:
`ADS-memory/reports/refactor/REFACTOR-complexity-sweep-2026-08-06.md`). Listed so
that "the audit passed" is never read as "all of this was checked."

**No test covers any of these defects. All ~9,900 package tests pass with them present** —
the ~1,400 tests the sweep added pin the *intended* mapping, not the fallback the
deleted `default:` arms used to provide.

- **Regression tests for the `Object.prototype` lookup-table class (5 sites).**
  `if`-chain → `const TABLE = {…}`; `TABLE[runtimeString]` now resolves inherited
  members where the original `===` + `default` was immune. Sites:
  `agent-runtime/src/claude-stream.ts:124,139` (`TASK_STATUS_ALIASES`),
  `agent-runtime/src/agent-protocol/pi-rpc/events.ts:209,239` (`PI_RPC_EVENT_HANDLERS`),
  `daemon/src/agent-executor.ts:490,530` (`EVENT_TYPE_TRANSLATORS`),
  `ui/src/react/components/Icon.tsx:27,683` (`ICON_RENDERERS`),
  `providers/anthropic-messages.ts:476,593` (`ANTHROPIC_FRAME_HANDLERS`).
  Fix is one line each (`Object.create(null)` or an `Object.hasOwn` guard), but the
  tests must feed hostile discriminants (`__proto__`, `constructor`, `toString`,
  `valueOf`, `hasOwnProperty`) — that input shape is what nothing currently exercises.
  `LITERAL_STARTS` in `json-line-stream.ts:285` was checked and is safe (single-char keys).
- **`maxToolTurns: 0` with no `executeTool`, across all five providers.** The
  extracted `*LoopExitReason()` functions check `maxToolTurns` before the surviving
  `!executeTool` guard; the originals did the reverse. `end` reason flips
  `'stop'` → `'max_tool_turns'`. Uncovered.
- **Empty-string `runId` on the idempotency replay path.** `run-lifecycle.ts:612`
  changed `if (existingRunId)` → `if (existingRunId !== undefined)`. Pathological, but
  uncovered.
- **Published-surface check for `@jini-ai/ui`.** The Icon barrel change was verified by
  *reading* `src/index.ts`, not by packing a tarball. The `ICON_RENDERERS` containment
  claim has no packed-artifact proof. Related and larger: `examples/minimal-host/`'s
  packed-tarball proof is a standing red spec, so there is no mechanism here yet.
- **Test *quality* of the ~1,400 added tests was never assessed.** The pass was scoped
  out mid-session. Nobody has diffed the modified test files for **pre-existing
  assertions weakened or deleted** inside the large additive diffs — the single
  cheapest way for this sweep to have lost coverage invisibly.
- **Barrel/export leakage — two confirmed leaks, rest unreviewed.**
  **`agent-runtime/src/providers/` leaks 76 symbols** onto the published surface:
  `src/index.ts` does `export *` from `providers/index.js`, so every new test seam in
  the provider batch is now public API. This is the big one. A second confirmed leak is
  in `agentic/src/a2ui/` (also a wildcard). Confirmed *clean*: `packages/ui/src/index.ts`
  (the old wildcard exported exactly `Icon` + `type IconName`; the explicit list is
  identical — nothing dropped), and all 103 new exports in `claude-stream` /
  `json-line-stream` / `acp` / `pi-rpc`, which reach no public entry point because every
  hop in that barrel chain is an explicit named list. Other packages unreviewed.
- **`acp/session.ts` has had no real-subprocess smoke run.** The 1218-line closure→
  `AcpSessionState` conversion was verified by line-by-line semantic reconstruction plus
  the 106 unchanged e2e tests — but never against a live ACP or pi agent. A rewrite that
  size deserves one before merge.
- **Flaky test, not caused by this work:** `agent-runtime/src/defs/__tests__/antigravity.test.ts`
  "does not accumulate one abort listener per poll interval" fails under full-suite load
  and passes 39/39 in isolation. `src/defs/` is unmodified. Timer-sensitive; worth fixing
  separately so it stops muddying baselines.
- **~12 thin orchestration wrappers in `agent-executor.ts` are exported but not
  unit-tested** — deliberate (the 246 characterization tests prove their sequencing),
  but never ratified.
- **`daemon/src/agent-executor.ts:1553`** — `child.stdout.on('data')` has no
  `try/catch`. Not reachable today (all four parsers emit literal `type`), but any
  future parser that forwards a raw `type` turns a malformed subprocess line into an
  uncaught exception that takes the daemon down. Worth a guard regardless of the
  lookup-table fix.
- **No green baseline existed before the sweep started** (`AGENTS.md` cloud-dispatch
  rule 1). One was reconstructed retroactively during the audit — daemon 831,
  agent-runtime 2524, ui 5236, renderers-react 496, agentic 808, memory 231, admin 407,
  http-kit 1275 pass / 40 known-pre-existing fail (`model-proxy.test.ts`, stale `dist/`).
  Also standing: 7 `R2-deep-path` `pnpm guard` violations in `packages/chat/**`, present
  at HEAD.

Open decisions carried from the handoff's §9, still unmade:

- **`providers/turn-loop-kit.ts`** — a shared loop-exit/frame-dispatch abstraction across
  the five providers. Deliberately not built. Note `ollama-chat.ts` is NDJSON with its own
  decoder, not SSE — only `azure-chat.ts` shares `runOpenAiCompatibleRequest`, so any
  shared abstraction must not assume three SSE consumers.
- **Lower `eslint.config.mjs` complexity to 10 and make `pnpm complexity` a hard CI gate.**
  Currently 15 and warn-only, so the sweep's gains can silently regress.
- **Doc drift:** the `failWithPayload` comment in `acp/session.ts` says "both call sites";
  there are three. Intent unverifiable, left alone.
- **Stale index:** `codebase-memory-mcp` holds 41,650 nodes / 87,792 edges against
  `AGENTS.md`'s advertised 61.9K / 153K, and is indexed at `9a13c824` — it cannot see any
  of this work. Re-index before relying on it.

## Priority

- **Extract a `features/html-viewer/` slice from `HtmlViewer` +
  `FileVersionManagerModal` into `@jini/ui`** (source:
  `apps/web/src/components/FileViewer.tsx` in the real Open Design fork/
  upstream). Same "read everything in full, find the real generic core,
  host-inject the rest" discipline already used for `viewer-shell`/
  `connectors`/`browser-chrome` — NOT a verdict that this is un-portable.
  A first pass (2026-07-18) sampled ~200 lines + a full state/handler grep
  and found real generic material worth a proper full-file read, not a
  reason to skip it:
  - `HtmlViewer` (~7,110 lines) — sandboxed HTML/iframe rendering + a
    postMessage bridge (possible overlap with `@jini/renderers-react`'s
    srcDoc sandbox core, check before duplicating), deck/slide navigation
    with zoom/fullscreen present, a full inline visual/DOM editor (click an
    element, edit live, undo/redo), and comment-pinning to rendered elements
    (related to `viewer-shell`'s already-shipped `CommentSidePanel`/
    `CommentSideDock`).
  - `FileVersionManagerModal` (~1,050 lines) — version history list +
    cached preview + restore; the list/preview/restore shape is plausibly
    generic even if the specific version-source data isn't.
  - Genuinely OD-specific, to be dropped or turned into host-injected ports
    (not ported): Cloudflare-specific deploy config, PPTX/template export,
    the board/pod live-collaboration system, brand extraction, and OD's own
    analytics event taxonomy.
  - Needs a real full read (both files, in full) before scoping the actual
    slice boundary — do not assume the split above is final.
  - **Also pick up `CodeWithLines`/`JsonPanel`** (two smaller, separate flat
    atoms also in `FileViewer.tsx`) in this same session — pulled out of a
    2026-07-18 flat-atoms dispatch specifically so they land here instead,
    since this session reads the whole file anyway.
  - **Learn from PR #5228 first** (the `MemorySection.tsx` decomposition
    attempt, closed 2026-07-15 without merging after an exhausting review
    cycle that surfaced real, pre-existing async/state-correctness bugs —
    see `packages/ui/source-map.md`'s memory-feature entry for the full
    writeup). Build the malformed-response / race-condition / missing-error-
    handling / stale-state-on-retry test gate *before* starting this
    extraction, not after discovering the bugs the hard way. Related,
    still-pending task: making that same test-category checklist a standing
    requirement in `ADS-memory/reports/jini-port/skills/fixing-open-design.md`/`-web.md`
    for future ports (tracked separately in this session's task list, not
    yet done).

## Moved from the CMS host todos (2026-12-09)

Moved verbatim from the CMS host `development/todos.md` in the 2026-12-09 audit, Pass 2. Paths and line references inside the items are as written in the CMS host.

## TODO, Jini (the marketing host + the assistant host, 2026-12-04; needs owner priority): AI Agents (J1/J2) + shared app-shell pieces
- **AI Agents**: spec at `<marketing-host-repo>/ADS-memory/.local-artifacts/codex-runs/2026-12-03-day/agents/SHARED-SPEC.md` (draft 2). My recommendation, sent to the marketing host pending the owner's go: `@jini-ai/agentic/agents` (+ `/node` SQL adapter), launch adapters in agent-runtime, React in admin, released as 0.8.0; about a week of Codex work after fix batches 5–8. Owner still to decide: build it, and whether the CMS host is the reference host.
- **Shell pieces the assistant host hand-rolled** (list: `<assistant-host-repo>/development/host-shell-breakdown.md` §4). Check overlap first: Jini already has `ui/features/notifications`, `settings/dialog`, `tab-strip`, `app-shell` (theme preference, toast), `ui-kit` IconButton, a connectors drawer, and `chat/react` ConversationList.
  - NotificationBell + inbox port (extend `ui/features/notifications`).
  - SettingsPopover (scheme/font/language).
  - AttentionCard / AttentionRow / SeverityChip ("what needs me now" dashboard).
  - A single-instance page-or-dock assistant (useAssistantDock + launcher); overlaps `bindAssistantDockShell`.
  - useNarrowWindow + a drawer.
  - SideTabs.
  - IconButton with a required label (check ui-kit's).
  - ConversationList gaps only: search and jump-to-message.

## TODO, Jini (the marketing host requests 2026-12-04; after the current fix batches): bound assistant dock + media gaps found while the marketing host moved its chat to bindAssistantDock (+184 host lines)
1. DockHeader: let the host FILTER or omit stock gear-menu sections (e.g. the Agent plugins preference). Adding sections already exists: `DockHeaderProps.additionalSettingsMenuSections`.
2. Bound state/pane feature toggles: daemon ledgers, AG-UI typed answers, mid-run posting, remote folders, voice. Host run/checkpoint/history ports may already fit `bindAssistantDockShell(binding, { state, pane })` overrides; check first.
3. Bound history-list override: paginated search, loading/error copy, busy controls, and a human-only flag for the subagents tip.
4. `useAgentFailureSurface`: bind the actions and render accepted-run failures, but leave refused start receipts to the host.
5. Publish the shared dock chrome CSS: FAB, dock header, history and menu.
7. `chat/react` AgentPluginUsage ("Using: <plugin>" chip): add an optional `onOpenPlugin({ pluginId })`. The chip becomes a keyboard-accessible button, with the × kept as a separate button. Hosts wire it to the already-exported plugin details modal (`@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-details-modal.hooks`, `PackageFilesModal`). Thread the prop through ChatPane. Also (both apps): move the assistant host's per-plugin layer tabs (Local improvements / Notes / Data; `<assistant-host-repo>/apps/desktop/src/renderer/pages/PluginLayerViews.tsx` + `usePluginLayers`) into @jini-ai/admin next to PackageFilesModal, as ready-made additionalViews over a small port.
8. Plugin viewer CSS: `AgentPluginDetailsModal` (agent-plugins) and `PackageFilesModal` (admin) ship with no CSS in 0.7.5. Their `jini-agent-plugin-source-modal` / `-tree-row` / `-browser` classes are styled only in the CMS host `apps/admin/src/styles.css:5368-5561`. Publish an opt-in, token-only stylesheet (e.g. `@jini-ai/admin/screens/plugins/package-files.css`) and drop the CMS host's copy. This fits both the 10-03 rule (hosts may still restyle the `jini-` classes) and the 12-03 'start from Jini's styles' rule. Ship it with item 7.
6. Media: a host seam for the upload label and poster (today `mediaUploadLabel` in `admin/src/screens/media/rules.ts` is fixed text).

## TODO, Jini (owner 2026-12-04 ~10:30 AM): browser agent for other websites — deploy setup + getting keys
- Once a browser step exists (for the logged-in "real Chrome" path), use it. Until then this is parked.
- Base: the marketing host's `content/agent-plugins/browser-playwright`. It uses a separate saved Chrome profile or the in-app browser, not the user's own Chrome. Safeguards are already built: approval cards for commits, refusing to type into password fields, credential capture into secure storage without the model seeing it, per-site access, and handoff for login/2FA/CAPTCHA. Not yet verified on a real logged-in site (the marketing host's stress run is pending).
- Plan: move the browser interface into Jini with Playwright as an optional plugin. Official APIs/OAuth first, browser second. Add a short per-provider guide (Stripe, Vercel, Resend first) plus a test call to confirm the key works. Desktop only. Fits the assistant host.

## TODO, Jini (owner 2026-12-02 ~2:30 PM): make Jini chat platform-neutral, then a React Native agent messenger — after the 0.7.5 release
Owner: a React Native bottom-sheet AI messenger as a Jini package; the app gets a backend URL + the user's session token, the backend keeps the API key and streams; the AI can do everything a human can (fill long forms from "I'm a Hispanic male, 25, straight", go to any screen, click any button). Many apps should be able to reuse it.
- **Do now-able part first (web-only, no React Native):** `@jini-ai/chat/react/headless` (useConversation, useRunStream, useComposer…) with lifecycle/storage/stream-source ports (useComposer touches window/document/localStorage/File today); move the frontend invocation handler to a universal entry; `@jini-ai/agentic/registry-driver` + form tools (`describe` / batch `set_values` with an expected draft revision / `submit` with human-only confirm bound to that revision via `core/gated-mutations`); the CMS host import updates (~36 files, 4 source) in the same change, no re-export shells (also update Jini's `examples/reference-web`).
- **DECIDED (owner 12-02 ~3 PM): get `@jini-ai/db` + kysely out of the chat package.** Today they are HARD dependencies of `@jini-ai/chat`, so every browser/phone install downloads them, though only `src/store/{sql,sqlite,pglite,postgres,runtime,legacy}` (~4k lines) uses them. The store contract (`src/store/ports.ts`, types only) already exists: move the SQL adapters into a new `@jini-ai/chat-store` (node; deps db + kysely; optional peers better-sqlite3 / pglite / pg); `@jini-ai/chat` keeps the ports, and server code gets a store injected. The CMS host: 25 files (12 source) `@jini-ai/chat/store*` → `@jini-ai/chat-store/*`.
- **Proposed target layout (Claude, 12-02; not yet approved):** `@jini-ai/chat` (universal: core, AG-UI, store ports, transports, server projection, `react/headless`) · `@jini-ai/chat-store` (SQL adapters) · `@jini-ai/chat-web` (DOM React UI, vanilla, browser bridges, CSS; the CMS host 118 files / 47 source move from `@jini-ai/chat/{react,browser,vanilla}`) · later `@jini-ai/chat-rn`. Agent control: `@jini-ai/agentic` (+ `/registry-driver`, form tools, optional `/react-hook-form` adapter) · later `@jini-ai/agentic-rn`. Reviewers (Sonnet/Codex/Neon) preferred keeping the web UI as a subpath; they did not weigh the hard db/kysely deps or the web peer list.
- **Round 3 review (12-02, `round3-*.md`) — agreed fixes:** chat-store is right but chat must never import it: add a `ChatBulkDeletion` port (`server/chat-cleanup-routes.ts:4` type-imports `store/sql`), keep port-only runtime helpers (history-tools, run-guarded store, lazy ledger, expiry sweep) in chat, kysely as one shared copy (peer), `store/legacy` to `@jini-ai/server`, desktop packaging must add chat-store (`electron-builder-files.test.ts:148`). Hoist `ChatPaneAgentToolAction`/bridge types into chat core before moving frontend-invocations. RN traps: RN defines `window` but not `document` (`useComposer` browserPageLifecycle crashes), `agent-plugin-chat-state.ts` window/CustomEvent, TransformStream/getReader (4 sites), structuredClone/EventTarget/AbortSignal.timeout, `credentials:'same-origin'`, guards miss `secureTextEntry`. Removing subpaths = 0.x MINOR bump (api gate). One stream is closer than thought (run-scoped delivery exists; only session minting is missing). assistant-ui: do NOT port useAssistantForm (DOM submit, private RHF internals) — borrow ~120 lines of ideas/tests; port only flatListScroll/ThreadRowsFlatList/ThreadMessages/ComposerInput/Primitive, MIT notice in NOTICE + package `files`.
- **OPEN OWNER DECISION (12-02):** separate `chat-web`/`chat-rn`/`agentic-rn` packages break Jini's L5 gate (`scripts/lib/injection-edges.ts`: packages may import only core/protocol; `injection-exceptions.json` empty). Option 1 (Sonnet; Claude recommends): UI stays subpaths (`chat/react`, `chat/native`, `chat/react/headless`), chat-store as a runtime-adapter with kernel + codec injected — the CMS host churn 28 files. Option 2 (Codex, Neon): satellite packages + a new owner rule "same-domain -web/-rn/-store may import their parent", after the L-KIT-CHAT/L-AGENTS injection lanes close — the CMS host churn ~160 files. Also: form submit approval via the bridge's `pageApproval` + revision fence (Sonnet) vs `core/gated-mutations` (server-side).
- **Later, React Native:** `@jini-ai/chat-rn` (sheet, transcript, composer, confirm card, expo/fetch + XHR stream source) and `@jini-ai/agentic-rn` (useAgentScreen/useAgentField/useAgentAction, navigation adapters). Daemon gap: the phone needs the attach stream today (sessionId/bindToken only minted on `GET /api/frontend-sessions/stream`) — v1 two streams, or a new run-scoped attach route. Build order: real-device streaming spike + Hermes run of agentic guards → extractions → one onboarding form + ~50-description eval set → sheet → backend starter template.
- **App-builder standard:** no ratified `data-tool-*` standard; builder emits a manifest (routes, JSON-Schema forms, sensitivity, effect class) + RN accessibility props + stable handles from builder node ids.
- **assistant-ui — DECIDED (owner 12-02 ~3:15 PM): no assistant-ui dependency at all.** Port only the code we need (MIT; keep the license notice + attribution) from these two packages, rewritten onto Jini's runtime: `@assistant-ui/react-hook-form` (`useAssistantForm`: set_form_field / submit_form / reset_form, approval on submit, sensitive-field exclusion) and `@assistant-ui/react-native` (native Thread/Composer/Message primitives on a shared runtime). Clone: `/Users/la/Programming/OSS-Repos/assistant-ui`.
- Design reports (2 rounds, A=Codex B=Gemini Neon C=Sonnet D=Claude merge): `ADS-memory/reports/2026-12-02-rn-agent-messenger/`.

## TODO, Jini (the assistant host requests 2026-12-02 ~4:15 PM; after 0.7.5; details `<assistant-host-chatui>/development/jini-requests-chat-ui.md`)
4. **Bridge message relay** (open-bugs `jini-bridge-no-message-relay`): mount `messageRelayRoutes` in `@jini-ai/daemon` `listenForBridge`; then trace the assistant host's 2 failed `mcp__jini__invoke` calls per Claude turn (`assistant-host-claude-invoke-failures`).
4b. **Tool-error UX (the assistant host `<assistant-host-toolerr>/development/jini-requests-tool-errors.md`):** (a) ToolCallGroup merges consecutive identical tool rows into "Name ×6 · 2 failed" (or a `groupToolRows` ChatPane option); (b) `describeToolCallDetail` keeps the plain sentence but adds the first diagnostic line (or a Details toggle) so invalid-argument reasons aren't hidden. (check_messages 404 = item 4.)
5. **Low priority (the assistant host OSS audit `<assistant-host-research>/oss-audit-2026-12-02.md`):** raise shiki peer ^1.24 → 4.x; ChatPane stick-to-bottom auto-scroll while streaming (stops when the user scrolls up, resumes at bottom); lazy-load Mermaid in ChatPane; a Skeleton loading component.
6. **License check — RemixIcon** moved to its own non-OSI license (Jan 2026, per the assistant host audit). Jini mentions it in 34 files (no npm dependency found — check whether icons are vendored SVGs/fonts or a CDN class, e.g. `packages/ui/package.json`, `packages/admin/src/react/kit.tsx`) and the CMS host in 8; decide keep vs replace against Jini's license policy.

### The assistant host → Jini requests (queued 2026-12-01, after the over-engineering cuts; ship in Jini 0.7.5+)
- From the assistant host's 29-task hand-check (<assistant-host-integrate>/development/real-tasks-2026-12-01.md, "Jini requests"):
  1. A resolved model/effort readiness state, plus a terminal turn event that releases the composer independently of CLI disposal; retries stay correlated to the original request and attachment grants. (the assistant host's #1 hole: turns stall.)
  5. Persistent chat surfaces with validated local formula bindings, plus document-linked chart/slide artifacts.

- Proposed 11-06, needs owner OK: after the the CMS host release, move hosted MCP sign-in orchestration from the CMS host features/external-mcp to Jini, because the marketing host needs the same thing for Higgsfield. The marketing host keeps a small version on @jini-ai/oauth + @jini-ai/mcp/federation until then.
- Requested by owner via the marketing host 11-06, after the the CMS host release: host-neutral agent plugins. Manifests move to extensions.jini (the reader already falls back to the legacy CMS host namespace) with keys id, displayName, summary, provides, hostSignals, card, and authMode + defaultTools on MCP entries (only higgsfield-media and resend use the legacy host-prefixed auth-mode and default-tools keys); Jini's parser owns them and reads old keys for a compatibility period; about 7 skill files reword tool names as capabilities, with host overlays for exact rules. Goal: the marketing host loads Jini plugins unchanged.

- **Jini (from the Opus review of the b6 cleanup, non-blocking):** make `tryRecordFailureReference` return undefined for `UNAVAILABLE_ERROR_ID`, so no boundary shows `ERR-0000-…` when the host ID port fails; cut the producer-less `tracker` field on `ActionFailureReporter`; charts provider `destroy()` failures no longer reach the reporter.

- **Jini cleanup (Opus review of b7, non-blocking):** one core helper for the start/run/end/rethrow tracing block (copied 7× in b7 + install.ts); shrink the member-proof options to a mailer wrapper in link-service; export failure copy should keep the cause; backup plan refusals shouldn't count as failures.

- [ ] 2026-12-06: Jini b8 CI-cost branch (codex/jini-errors-b8, ledger commit e1ba5e3dc) PARKED, not in 0.7.7. Its typed full scan reveals more error-gate debt than the old ledger (catch-reads-error 826→1057, failure-text-from-catalog 77→163, no-generic-failure-text 45→105), so `check:errors --strict` fails the ratchet on the reconcile commit. Needs a design call: either compute the base ledger with the same typed scan, or allow one explicit reconcile. Do not raise allowances silently. Keep codex/jini-errors-b1..b8 branches until decided.

- 16:15 (12-06) the app-builder host add-ons gap list (app-builder-cc; evidence <app-builder-host-repo>/ADS-memory/.local-artifacts/codex-jobs/app-builder-plan-addons-report.md) → Jini 0.7.9, not 0.7.8: (1) admin binding + route-mount bundle for non-Express host incl. Agent Plugin uninstall/ZIP clients; (2) local add-on host assembly; (3) management→chat bridge = extract the CMS host installed-extension registrar; (4) external-MCP local assembly + roster→refresh→next-run proof. Codex plans each after the 0.7.8 publish.

- 17:30 (12-06) the app-builder host Design canvas → Jini 0.7.8: fold into the canvas2/canvas3 lane briefs (second cloud batch, needs owner OK): (1) full toolbar (select, hand, shapes, arrows, text, draw, image, eraser, library, export, undo/redo); (2) host-owned 'screen' items: register an element per screen, drag/resize/multi-select, position+scale callbacks so the host DOM card follows move/resize/pan/zoom without blocking canvas pointer events; (3) persisted free drawing (element JSON) via a host save port, stable item ids; (4) agent-tool parity: arrange items by id. Reference only (not applied): <app-builder-host-repo>/ADS-memory/.local-artifacts/codex-jobs/app-builder-design-board-editable-partial.patch (design.board.arrange, drawing validation, limits). Today the app-builder host uses raw @excalidraw/excalidraw 0.18.1 viewModeEnabled.

- 18:00 (12-06) Jini gaps for later: (a) admin Sidebar reorder + show/hide option (app-builder-cc 12-06: owner wants the assistant host's sortable sidebar + compact 'Sidebar links' footer row in the app-builder host and all apps): wire @jini-ai/ui/sortable (lifted by the medium lane) into @jini-ai/admin Sidebar via a storage port, plus registry commands reorder/show-hide and a one-line footer row (disclosure left, RailToggle right). Refs: the assistant host apps/desktop/src/renderer/components/{AppSidebar.tsx,sidebar-order.css}, nav/{sidebar-layout,sidebar-preferences}.ts, hooks/use-interface-preferences.ts. Second-batch 0.7.8 lane after medium lands; owner OK relayed by app-builder-cc 12-06 ("Let that work get done") — confirm directly in the second-batch ask; (b) the CMS host-side change for the cleanups lane's held-back.ts doc; (c) the app-builder host app-admin + headless CMS P0 asks (portable admin host for a second host, identity stores, app-host data assembly SQLite/Postgres + paired DB+blob backup, cms/headless/* + React visitor registry) — plan after 0.7.8/0.7.9; refs: <app-builder-host-repo>/ADS-memory/.local-artifacts/codex-jobs/app-builder-plan-app-admin-report.md, app-builder-plan-cms-report.md.

   [?] the marketing host dup-audit (awaiting owner go): outbox authority recheck before each attempt + read-back reconcile of unknown outcomes (the marketing host sending exact gaps); redactUserText safe-ID allowlist (small); server-held-key model broker + spend ledger + providerWire (large); subject-erasure orchestration. Already in Jini: db migrate legacy ledger, http-kit (the marketing host checking health/readiness).

- 20:40 (12-06) Jini 0.7.9 (owner 12-06: memory profiling in every app): (1) `diagnostics.memory.get` AI read command over the same snapshot the UI shows (iron rule; the CMS host has no AI tool for it today); (2) ready-made memory chip + breakdown modal composite in @jini-ai/ui/resource-monitor (settings-area summary → modal: App group + per-workspace groups, Stop per workspace), the CMS host's ResourcesPanel.tsx/desktop-resources.ts as the reference; (3) server-only sampler path for web apps: export the grouping/grading (groupMemoryMetric, readDesktopMemory's non-Electron part) and the 1.5 GB / CPU ≥80% ×2 warning rules from a non-Electron entry (e.g. @jini-ai/platform/process) so servers don't depend on desktop-host (marketing-host-fb 12-06); move the warning policy out of the CMS host desktop-resources.ts into it. Playbook §9b item 7 added. Ping app-builder-66 (was app-builder-cc, handed off 12-06) + marketing-host-fb + assistant-host-9b when 0.7.9 publishes (the app-builder host uses a thin interim read tool; the marketing host waits). Kuinetic/ai-dev-shop: n/a.

- 12-07 Jini gaps from the the assistant host refactor (assistant-host-9b; NOT fixed in 0.7.8; full notes read-only: <assistant-host-refactor>/development/jini-requests-ui-swaps-2026-12-06.md + jini-requests-storage-2026-12-06.md) → Codex plans after the 0.7.9 fixes land, dedupe vs the the app-builder host asks above first: (1) Memory UI: host-configurable record actions/scopes/candidate states (review, pin, Trash+undo, per-conversation/all-runs), optional extraction/connector sections, host pagination; (2) Skills: read-only plugin-owned inventory + slots for catalog/import, learned-skill review, host approval; (3) External MCP tab: card/action + credential slots, three-state per-tool grants (none/read/write) with eligibility, source ownership, mutations via host ports (overlaps the app-builder host add-ons item 4); (4) FileDrop: headless capture-phase drag-only target, disabled state, opt-in directory expansion, original Files passed through, browse/paste optional; (5) MentionAutocomplete: controlled picker/results view with no own textarea/trigger, existing selection, async results, host limits, per-item disable; (6) NotificationsTab: custom preference groups, injected permission/system-settings/test-delivery ports, hide sound when unsupported; (7) RecurringSchedulePicker: hourly values carry timezone, time/summary localization hooks (hard-coded "at", 12-hour), focus return, publish its stylesheet, extension path for cron + one-off; (8) Charts: pinned browser provider for ChartHost (pie, donut, bar, line, area, compact previews, comparison series, formatted values, long labels) — the assistant host keeps Recharts until then; (9) panel-kit useFocusTrap: host-supplied focusables, delegated native/portal activation, nested modals; (10) Storage: exported sync transaction helper over a borrowed node:sqlite DatabaseSync (immediate/deferred, real nested savepoints, primary-error preserved) + a sync migration entry point.

- 12-07 (cms-host-04, from app-builder-66): admin-surfaces gaps for Jini 0.7.9. The app-builder host is building local HTML/JS plugins on @jini-ai/agent-plugins/admin-surfaces 0.7.8.
  1. `readAdminSurfaceFile` and its CSP headers need a `LoadedAdminSurface` built on a `TrustedPluginPackage`. Export a plain `adminSurfaceFileHeaders()`, or accept a bare descriptor.
  2. The trust gate admits only bundled, digest-pinned plugins. Add a supported path for user-installed (non-bundled) surfaces, with file containment, so the app-builder host can stop bypassing the loader.
  3. `useAdminSurfaceFrame` takes only an HTTP-shaped `AgentPluginSurfacesPort`. Add a non-HTTP (in-process/IPC) port for desktop hosts; this overlaps the non-Express admin mount lane.
  Dedupe against the 12-06 add-ons list (todos.md:2775) when Codex plans that lane.

- [ ] 12-07 (cms-host-04) the marketing host asks for 4 general AI tools in Jini, each a tool plus a host port where the app owns storage. NOT scheduled; the owner picks the release.
  1. Undo the last AI action: a reversible-action log, each tool declares an inverse or "can't undo". Build on the delegated receipts (2b140c797) and dedupe with the the app-builder host "turn receipts+undo" extract (line 2773).
  2. [x] shipped 0.7.9 (df01cf7a9, approved host-bound download saves in media): Browser download into the app's file/media library under a folder, keeping the source URL (Playwright + AINSEP).
  3. [x] shipped 0.7.9 (4eae1a628, host-bound chart and table snapshots): Save a rendered chart (image + data + spec) as a findable item.
  4. [x] shipped 0.7.9 (1b06530bd, 914c1707b, f47d86e32: folder tools, admin library folder bar, per-site folder membership): Media folders: check whether cms/media MediaRecord holds a folder/path and AssetTreeBrowser shows it; add if not.
  Likely users: the marketing host, the assistant host, the studio host, the app-builder host.

- [ ] 12-07 (cms-host-04) the marketing host's AdminShell gaps, which block moving the marketing host's Studio onto AdminShell. NOT scheduled; the owner picks the release.
  1. [x] shipped 0.7.9 (6edcfab9c, `topbarStart`; title optional/replaceable NOT verified): A `topbarStart` slot before the title (Back/Forward), with the title optional or replaceable.
  2. [x] shipped 0.7.9 (6edcfab9c, `topbarEnd`; placement relative to `assistantAside` NOT verified): A right-aligned topbar group (connection pill, chat icon, gear) inside the column that `assistantAside` shrinks.
  3. Per-link nav options. `soon` already exists. Missing: `title`, extra DOM attributes (`data-agent-element`), child items.
  4. A non-path route adapter (hash route plus a typed navigator).
  Dedupe with the the app-builder host header / bolt-style shell asks (app_factory decisions 12-03).

- [ ] 12-07 (cms-host-04, low, asked by the app-builder host) Jini telemetry relay returns the minted incident ID. The CMS POST /telemetry returns 204 with no ID today, so a browser error-boundary reference (admin core/react/bind-react.ts DefaultRecoveryBoundary) never matches the server incident. Return the ID minted by createErrorReporter and show it as the boundary's reference. Users: the app-builder host, the CMS host.

- 12-07 Jini asks from the assistant host Wave 4 (assistant-host-9b; reports read-only: <assistant-host-refactor>/development/refactor-wave4-{delete,readers,nav,shell}-report-2026-12-07.md, "For cms-host-04" sections) → for 0.7.9+ planning, owner schedules; dedupe with the 12-07 the assistant host list above (item 7 cron/one-off overlaps): (1) Routines: one-time deadline + five-field cron schedules (the assistant host keeps its scheduler until then); (2) durable-runs: bridge from an existing event-log run projection that keeps run IDs + terminal ordering (the assistant host keeps chat-runs); (3) published loopback MCP OAuth binder: host vault with revision-aware writes, per-attempt cancel, declared/DCR clients (pairs with the desktop in-app sign-in window gap, open-bugs 883); (4) navigation manifest: typed entity targets instead of untyped item/tab, and a desktop delivery receipt separating unobserved destination from unknown_page/unknown_item/invalid_tab; (5) canvas: composable DevicePreviewFrame taking a host-rendered document + marks (replaces the assistant host ScreenFrame). FYI: file-processor@0.7.8 is on npm incl. ./read/{pdf,docx,xlsx}; @jini-ai/file-reader is an npm 404 (never published; ask owner before any first publish).
