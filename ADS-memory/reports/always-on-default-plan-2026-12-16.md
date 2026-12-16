# Always on by default — plan (Codex, 12-16) + steward approval

Coordinator(Review Mode): **Make Always on a Jini default, with one shared settings implementation and a mandatory hosted lock.** A version bump alone cannot fix all five apps today. There are three independent requirements for reuse — a persistent executor, stable chat identity and a compatible runtime launch.

## 1. Jini implementation, in build order

Paths below are relative to `packages/`.

### Unit 1 — Default lifecycle and safety policy

Change `daemon/src/agent-executor/live-chat/options.ts:18–42,85–110` and `agent-executor/launch.ts:498–513,557–588`.

- Make `hold` and `peerTurns` optional in `LiveChatsOptions`. Resolve omitted `liveChats` to enabled defaults.
- Supply a daemon-owned hold/release implementation, bounded in-memory peer store, pool, scheduler, **15-minute idle timeout** and seven-day dormant lease. Preserve explicit overrides and legacy aliases.
- Make `allow:false` **or** `multiPrincipal:true` force off, including mailbox creation. Currently multiple principals only produce a warning (`live-chat/registry.ts:269–289`).
- Local single-user hosts default on. Hosted hosts set one flag, `liveChats: { multiPrincipal: true }`. Propagate established hosted policies automatically. Lock and drain on unexpected additional principals.

**Tests:** omitted options, explicit overrides, legacy compatibility, hosted lock precedence, no mailbox access when locked, idle release and pool eviction.

### Unit 2 — Mailbox and durable storage

The daemon owns `PeerInboxPort` and `PeerTurnStore` (`live-chat/ports.ts:32–73`). MCP owns `createMailboxInbox` (`mcp/src/server/mailbox.ts:414–442`).

Extract the Node mailbox implementation into a small dependency-neutral leaf package, retaining MCP’s existing re-export. Both the daemon’s local defaults and server preset can then instantiate it without a daemon → MCP dependency. Open it lazily, once per host.

Export `createSqlitePeerTurnStore` and `createLiveChatSettingsStore` from daemon Node storage subpaths. Use the host’s application-data SQLite database by default, with a Jini-managed application-scoped database for standalone hosts.

**Tests:** cross-executor delivery, deduplication, sleeping address retention, expiry, shutdown, restart and package-boundary checks.

### Unit 3 — Connect every execution path

| Entry point | Change |
|---|---|
| `daemon/src/run-services.ts:24–41` | All executor bindings inherit defaults, including injected factories. |
| `daemon/src/host/ports.ts:31–43,72–81`; `host/turn.ts:162–173` | Automatically construct `liveChat` from trusted workspace, principal and `conversationId`. Resolve the saved setting before dispatch. Leave unrelated jobs one-shot. |
| `daemon/src/host/index.ts:39–49,154–162` | Bind credential revocation and expose settings and close operations. Drain sessions through `host/shutdown.ts:52–72`. |
| `server/src/create-local-node-daemon.ts:355`; `compose-jini-kernel.ts:396`; `kernel-base.ts:297,371–382` | Assemble shared defaults, persistence and shutdown at kernel scope. |
| `server/src/builtin-features.ts:273–293`; `daemon/src/continuation/run-start-handler.ts:119–134` | Extend `ResolvedRunInput` with optional trusted `liveChat` identity and forward it. Custom `onRunStarted` still owns dispatch. |
| `chat/src/server/durable-runs/accept.ts:15–29` | Carry accepted workspace, principal and conversation identity through launch. This factory delegates execution. AG-UI’s server export handles streaming (`core/ag-ui/server.ts:19,68`). |

**Tests:** two turns through each factory reuse one eligible process, separate conversations never share one, ordinary jobs exit, shutdown releases everything.

### Unit 4 — Make process reuse actually work

**Critical finding:** Claude is currently the only registered persistent adapter (`live-chat/registry.ts:25,234–242`). It also requires `filesystemRoot` and rejects several existing MCP launch configurations (`live-chat/adapters/claude-stream-json.ts:49–68`).

Implement the session-scoped, owner-turn-gated MCP endpoint from the design §12.3, private runtime staging and compatible local launch preparation. Preserve filesystem and tool restrictions.

Complete Codex app-server, ACP and pi-rpc adapters in `agent-runtime` and daemon per design §§10,13. Keep their peer turns record-only. Unsupported runtimes retain resume and mailbox delivery.

**Tests:** same PID across turns, idle sleep/resume, credential rotation, denied idle/peer tools, policy-change restart and runtime-specific fallback.

### Unit 5 — Settings and persistence

Reuse `resolveAlwaysOn` (`daemon/src/agent-executor/live-chat/setting.ts:19–23`).

**Precedence:** hosted lock → chat override → person preference → `true`.

Persist nullable overrides keyed by `(workspaceId, principalId, chatId)` and `(workspaceId, principalId)`. Provide authenticated read/update/reset operations through Jini HTTP and desktop IPC adapters. Turning off retires affected sessions after their current turn.

Keep the bounded agent snapshot (`daemon/src/chat-settings.ts:73,99`) and expose a separate UI settings DTO usable before any run.

Add the default settings client to `ChatTransport` (`chat/src/core/transport.ts:127`). Have `ChatSettingsDialog.tsx:37–46,118–123` resolve its port automatically, retaining explicit overrides. Forward active conversation identity through admin `DockChatPane.tsx:105–127`. Show **Always on**, **Default for my chats**, and **Use my default**, with locked and runtime capability explanations.

**Tests:** precedence matrix, restart persistence, inherited changes, disabled hosted switch, failed saves and switching conversations.

## 2. Consumer rollout

All five upgrade together. Export a shared `AlwaysOnSettings` component and settings transport adapters so consumer changes contain no lifecycle policy.

| App | Current path and remaining migration |
|---|---|
| **Jenzi** | `features/chat/src/server/agent.ts:225,340,464–468,544` uses persistent AssistantHost with conversation ID. Engine default reaches it automatically after Unit 4. Shared dialog at `features/chat/src/react/index.tsx:284`. Expose settings through its custom transport (`hooks.ts:645`). |
| **Tovu** | Website directly creates executor in `agent-daemon-scope-runtime.ts:142` and runs it in `agent-daemon-run-launch.ts:66–106`. Pass trusted chat identity, existing idle hold and hosted detection (`packages/contracts/src/assistant-native-fallbacks.ts:31`). Admin already uses the dialog (`AssistantDock.tsx:53`). Desktop AssistantHost inherits defaults (`desktop-chat-main.ts:171`). |
| **Open-Marketing** | `apps/agent/src/runtime/cli.ts:261,339,408` creates an executor per attempt. Move ownership to sandbox lifetime, retain per-turn credentials and pass conversation identity. Shared dialog already wrapped at `assistant-dock.tsx:149–153`. |
| **Sanaa Studio** | `packages/chat-agent/src/native.ts:54–74,99,123` recreates and disposes runtime per turn. Move ownership to the persistent worker, propagate conversation ID from `features/chat/src/service.ts:188–190`, coordinate worker parking (`chat-agent/src/index.ts:42`). Shared dialog at `assistant-header.tsx:77`. |
| **DoItForMe** | AssistantHost plus three delegated executors (`desktop-chat-main.ts:299,322`; `features/chat/src/adapters/chat-host.ts:49–71`). Share lifecycle and forward shutdown across all three. Add `<AlwaysOnSettings />` to its custom AI-agent settings panel (`apps/desktop/src/renderer/composition/admin-settings.tsx:25–26`) and expose the IPC adapter. |

Direct provider/API paths have no resident CLI process. Show their actual capability in settings.

## 3. Release gate

Run cloud CI against all five packed consumers, proving default-on operation, both opt-out scopes, retained sleeping addresses and hosted isolation. Include custom transport integration in each fixture.

**Owner decisions remaining:** None. The December 16 decision establishes the default. The shared mailbox extraction and storage layout are implementation recommendations.

Read-only investigation completed. No files changed or builds run.
## Steward review (jini-7a, 12-16): approved with these amendments

1. **No new package for the mailbox.** `mcp/src/server/mailbox.ts` needs only `node:*` and `@jini-ai/core` (plus a type from `tool-protocol`). Move the mailbox store into `@jini-ai/daemon` behind a Node subpath (e.g. `@jini-ai/daemon/live-chat/node`), and keep `createMailboxInbox` re-exported from `@jini-ai/mcp` unchanged. `@jini-ai/mcp` already peer-depends on daemon, so no new edge.
2. **Split Unit 4.** 4a (ships with units 1–3): make the Claude adapter work on every Jini path. Remove the hard `filesystemRoot` requirement or default it from the workspace, and accept the MCP launch configs that AssistantHost/apps actually use. Without 4a the default does nothing for Jenzi. 4b (separate PR, after): Codex app-server, ACP and pi-rpc adapters.
3. **Hosted safety is not optional.** Default on only when the host is local single-user. `multiPrincipal: true` or `allow: false` forces off with no mailbox. A second principal seen at runtime locks and drains. Tovu's website and OM's sandbox must set the hosted flag in the same release wave, and the PR description says so.
4. **Order and PRs:** PR A = units 1 + 2 + 3 + 4a (Jenzi works on a version bump). PR B = unit 5 (settings switch and persistence; Jenzi/Tovu/OM/Sanaa get the switch through ChatSettingsDialog, DoItForMe adds `<AlwaysOnSettings />`). PR C = 4b. Each PR to main with tests; tsc, builds and suites run in CI only.
5. **App rollout is each app's own session**, from the table in §2, after PR A ships.
