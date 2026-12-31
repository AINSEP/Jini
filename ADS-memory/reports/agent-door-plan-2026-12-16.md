# Jini Agent Door — autonomous testing plan

**Recommendation:** Ship a reusable `@jini-ai/agent-door` package. Connect it to the same chat session, approval surfaces and UI that the application already uses. An application supplies its existing objects and build configuration. Jini owns the adapters, protocol, discovery and automation.

The [first draft](ADS-memory/reports/agent-door-design-2026-12-16.md) substantially underestimates what Jini already provides.

## 1. What already exists

Paths below are relative to `packages/` unless otherwise indicated.

| Capability | Existing implementation | Missing piece |
|---|---|---|
| Chat execution | `daemon/src/host/ports.ts:129–138` exposes `AssistantHost.startTurn`, lifecycle streaming and terminal waiting. | External adapter |
| Chat client | `chat/src/core/transport.ts:38–74,127–140` defines `ChatTransport`, checkpoints, terminal events and reattachment. | Shared observation and correlation |
| Durable completion | `chat/src/core/assistant-client/durable-run-subscription.ts:64–80` handles saved outcomes. | Cursor-based external reader |
| AG-UI | `chat/src/core/assistant-client/ag-ui-approval-relay.ts:229,421–437` handles interrupted turns and approval routing. | Expose logical turn state |
| Approvals | `daemon/src/surface-exchanges.ts:324–346`, `daemon/src/bound-confirmations.ts:38–41`, `ui/src/features/mcp-ui/confirmation-store.ts:73–89` | Observable pending cards and source aggregation |
| Federated MCP | `mcp/src/federation/approvals/call-confirmation.ts:51–60` already delegates to human confirmation. | Observe that existing exchange |
| UI | `agentic/src/core/dom/page-port.ts:33–60` supplies renderer automation. `agentic/src/core/dom/model-context.ts:55–68` registers tools. | External invocation and live capture |
| MCP | `mcp/src/server/http-tool-server.adapter.ts:253–280` already provides authenticated Streamable HTTP. | Door tool registrations |

`chat-core` now lives under `@jini-ai/chat/core`. GenUI is a separate projection (`agentic/src/core/gen-ui/index.ts:4–12`). Neither projection should determine completion independently.

The server preset already mounts lifecycle routes (`server/src/builtin-features.ts:291–297`). Its extension point exposes lifecycle and data directory (`server/src/create-local-node-daemon.ts:369–373`).

## 2. Proposed public API

Keep the package optional, with separate Node and browser entry points. Put shared observable contracts in `@jini-ai/core` to prevent dependency cycles.

```ts
// @jini-ai/agent-door
mountAgentDoor(options: {
  appId: string
  dev: boolean
  enabled?: boolean
  target: DoorTarget
  chat?: DoorChat
  approvals?: readonly ApprovalSource[]
}): Promise<{ close(): Promise<void> }>

fromAssistantHost<S>(
  host: AssistantHost<S>,
  defaults: () => TurnInputDefaults<S>
): DoorChat

fromChatTransport(
  transport: ChatTransport,
  context: () => ChatContext
): DoorChat

mergeApprovalSources(
  sources: readonly ApprovalSource[]
): ApprovalSource

// @jini-ai/agent-door/electron
electronTarget(window: BrowserWindowPort): DoorTarget

// @jini-ai/agent-door/web
webTarget(target: URL | PlaywrightPagePort): DoorTarget

// @jini-ai/agent-door/browser
registerDoorSurface(options?: {
  page?: DriverPagePort
  approvals?: readonly ApprovalSource[]
}): () => void
```

**Default integration:** instrument Jini's `useChatPane` and `useRunStream` through an optional in-memory observer. Register mounted panes, guarded `sendPrompt`, active conversations, attempt IDs and results automatically. Jini already has guarded agent-driven sending in `chat/src/react/features/chat-pane/hooks/useChatPaneAgentControl.hooks.ts:55–71`.

The browser entry installs that observer. No application implements `sendChat`, `readEvents` or a second chat service.

For custom stores, the entire escape hatch is:

```ts
interface ApprovalSource {
  source: string
  list(): Promise<readonly PendingApproval[]>
  answer(input: ApprovalAnswer): Promise<AnswerReceipt>
  subscribe?(changed: () => void): () => void
}
```

Ship adapters for surface exchanges, bound confirmations, AG-UI interruptions, confirmation documents and UI Kit dialogs. Add registration at card creation and disposal because token stores alone lack presentation and answer callbacks.

Use opaque, source-qualified IDs. Preserve owner, window, conversation, run, expiry, allowed decisions and checkbox IDs internally. Never expose redemption tokens.

## 3. Application wiring

These are proposed integrations after the shared work. Each renderer registers once with `registerDoorSurface()`, automatically included by Jini's dev-enabled chat provider where available.

### Consumer A

```ts
await mountAgentDoor({
  appId: 'consumer-a', dev, target: electronTarget(win)
})
```

`features/chat/src/server/agent.ts:340,464,478` already uses Jini's assistant host. `apps/shell/server/api.ts:596,687–711` also supports provider execution and its own durable follower. Observe the shared renderer transport (`features/chat/src/react/hooks.ts:413–423`) to cover both.

Automatically merge workspace and Expo confirmation documents (`api.ts:194–260`) with app-backend dialogs (`features/app-backend/src/react/records.tsx:89–90`). Preserve their distinct redemption paths. Leave `daemon-http.ts:34` as the internal run bridge.

### CMS host

```ts
await mountAgentDoor({
  appId: 'cms-host', dev,
  target: desktop ? electronTarget(win) : webTarget(url)
})
```

Admin uses Jini transport and durable follow (`apps/admin/src/lib/assistant-transport.ts:19–27`). Desktop uses `AssistantHost` (`apps/desktop/src/workspace-chat-runs.ts:73,120`). AG-UI approvals already park and resume through Jini (`apps/website/src/assistant/admin-ag-ui-approvals.ts:59–77`). Add terminal status forwarding to desktop's reducer and support visitor directives (`apps/site-chat/src/site-assistant-transport.ts:373–385`).

### Second consumer

```ts
await mountAgentDoor({
  appId: 'second-consumer', dev, target: webTarget(url)
})
```

Jini accepts and settles runs (`apps/server/src/runs.ts:171,418`). Studio exposes `ChatTransport` and terminal checkpoints (`apps/studio/src/features/chat-run/model/session.ts:175–187,714`). Register its existing custom `ApprovalCard` with Jini's generic card observer. Retain SQL ownership, digest and expiry checks (`features/safety/src/sql-confirmation.ts:59–103`).

### Consumer B

```ts
await mountAgentDoor({
  appId: 'consumer-b', dev, target: electronTarget(win)
})
```

Its Jini fetch-SSE transport wraps custom events (`apps/studio/src/shared/chat-transport.ts:33–45,75–85`). Forward explicit successful terminal status and register its custom approval component (`chat-approval.tsx:18–25`).

### Consumer C

```ts
await mountAgentDoor({
  appId: 'consumer-c', dev, target: electronTarget(win)
})
```

Reuse its Jini AG-UI client (`features/chat/src/react/chat-transport.ts:162–180`) and existing batch/browser approval handlers (`ChatSurfaces.tsx:72–90`). Register the custom question form through the shared observer.

## 4. MCP tools

| Tool | Input → output |
|---|---|
| `chat.list` | `{}` → conversations, active runs |
| `chat.send` | `{text,conversationId?,requestId?}` → conversationId, runId |
| `chat.read` | `{runId,cursor?,waitMs?}` → events, text, cursor, status, done, pending |
| `chat.stop` | `{runId}` → status |
| `approvals.list` | `{runId?}` → cards, sources, choices, expiry |
| `approvals.answer` | `{id,decision,picks?}` → receipt |
| `ui.navigate` | `{page,params?}` → location |
| `ui.click` | `{handle}` → resulting state |
| `ui.type` | `{handle,text}` → resulting state |
| `ui.read` | `{handle?}` → visible text |
| `ui.snapshot` | `{}` → controls, handles, state |
| `ui.screenshot` | `{handle?}` → MCP PNG image |

Long-poll returns immediately on approval or terminal settlement. `done` requires succeeded, failed or canceled evidence. Interrupts, silence, disconnects and HTTP EOF never establish success.

## 5. Transport, gating and authentication

Use **MCP Streamable HTTP plus `jini-mcp door --app <id>`** for stdio clients. Defer A2A. Mailbox (`mcp/src/bin/mailbox.ts:28–38`) handles peer messaging, while browser-bridge tools (`mcp/src/server/tools/browser-bridge-tools.ts:9–27`) operate in the opposite direction.

Default enabled in development and disabled in production. Bind loopback, reject browser Origins, enforce exact Host and audit every operation.

**Authentication recommendation:** Automatically discover a random per-launch bearer through an owner-only `0600` registry file, extending `sidecar/src/daemon-registry.ts:24–36`. Tokenless loopback exposes approval authority to local callers and browser-origin attacks, while a stable token unnecessarily extends compromise across restarts ([MCP security requirements](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)).

## 6. Build sequence

Estimated production lines, excluding tests.

| Unit | Lines | Independent proof |
|---|---:|---|
| Contracts and run observer | 350 | Replay, deduplication, delayed terminal, disconnect |
| Chat and AG-UI adapters | 500 | CLI, provider, interruption, resume, cancellation |
| Approval registry and adapters | 650 | Three colliding sources, checkbox subsets, expiry, replay |
| MCP tools, discovery and shim | 550 | Real HTTP/stdio parity, wrong token, hostile Origin, restart |
| Renderer and desktop drivers | 650 | Navigation, fill, live screenshots, sandboxed cards |
| Presets and consumer integration | 350 | Five real consumer smoke tests, production absence |

**Total approximately 3,050 lines plus tests.**

## 7. Owner decisions

- **Human-only approvals:** Consumer A explicitly sets `agentMayConfirm={false}` and a second consumer checks trusted input (`ApprovalCard.hooks.ts:53`). Recommend an explicit isolated test-profile authorization for these cards. Preserve normal human-only restrictions.
- **Web attachment:** recommend a Jini-managed Playwright test page by default. Controlling an arbitrary existing browser tab with its authenticated session requires an authorized browser attachment or extension. Electron can capture its existing window directly.

## 8. Steward review (jini-7a, 12-16): approved with these amendments

1. **Own package, optional heavy deps.** `@jini-ai/agent-door` is accepted as its own package: its
   Electron and Playwright adapters must not ride into `@jini-ai/mcp`. `electron` and `playwright`
   are optional peer dependencies reached only through the `./electron` and `./web` subpaths. Add
   it to `packages/README.md`, CAPABILITIES.md and the guard's metadata, like every package.
2. **Specify the renderer-to-door channel in unit 1.** Chat panes, approval cards and page tools
   live in the renderer, but `mountAgentDoor` runs in Node. Unit 1 must define the one channel
   between them: Electron through the preload bridge (`@jini-ai/desktop-host`), web through the
   managed Playwright page's exposed binding. Every tool call crosses it, and its message
   types live in the contracts module.
3. **Human-only cards.** Cards a host marks human-only (consumer A `agentMayConfirm={false}`, a second consumer's
   trusted-input check) stay human-only by default. The door may answer them only when the build is
   dev AND the host passes `testProfile: true` (or `JINI_AGENT_DOOR_TEST_PROFILE=1`). That is the
   "explicit isolated test-profile authorization" of §7. Production can never enable it.
4. **Web target:** a Jini-managed Playwright page is the default, as §7 recommends. Attaching to
   the user's own browser tab is out of scope.
5. **Unit 6 boundary.** Jini ships the presets and proves them in `examples/minimal-host` and
   `examples/reference-web`/`reference-desktop`. The five apps wire it in their own repos after the
   release; Jini does not test the apps.
6. **Auth as §5 recommends:** a random per-launch bearer token, found automatically through the 0600
   registry file. No human ever copies it.

Order: units 1+2, then 3+4, then 5, then 6. Each is a PR to main with real tests, and CI is the judge.
