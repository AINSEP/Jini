# @jini-ai/agent-door

Observe one host's logical chat turns from Node or a renderer. The package accepts the
existing host or transport and keeps its own in-memory read cursors. Only an enabled mount opens a listener.

## Node

```ts
import { fromAssistantHost } from '@jini-ai/agent-door';

const chat = fromAssistantHost(host, () => ({ agentId, conversationId, scope }));
const { runId } = await chat.send({ text: 'Summarize this workspace', requestId: 'request-1' });
const first = await chat.read({ runId, waitMs: 5000 });
const next = await chat.read({ runId, cursor: first.cursor, waitMs: 5000 });
chat.close();
```

Use `fromChatTransport(transport, () => ({ history, conversationId, agentId, context }))`
for a provider or AG-UI client. Supply the current history before each send. The adapter
appends the user message and allocates a fresh attempt. Reusing a request ID within the
same adapter returns the same receipt for the same input. A new attempt needs a new ID.

## Mounted chat

```tsx
import { observeChatPanes, serveDoorChat } from '@jini-ai/agent-door/browser';

const chat = observeChatPanes();
const serving = serveDoorChat(binding, chat);
const tree = (
  <JiniChatProvider transport={transport} observer={chat.observer}>
    <ChatPane {...paneProps} />
  </JiniChatProvider>
);
```

Create one observer per renderer before mounting. A send requires one matching pane.
The pane applies its own selection, redaction, attachment and send guards. Ordinary user
turns and reattached subscriptions are observed through the same provider.

## Channel

Create one `createDoorChannel()` in Node per trusted renderer. Send calls through
`channel.call({ kind: 'call', id, tool, input })` with a fresh ID for each invocation.
Expose only its `binding` to the renderer through the desktop-host preload bridge in
Electron, or a managed Playwright page's exposed binding on the web. The binding accepts
a `next` request or a correlated result or error. Pulling the next call while previous
ones run lets Stop proceed during a waiting read. Close the channel on navigation or
teardown. This releases outstanding calls and ends the renderer's serving loop.

Pass the renderer registries as the third argument to `serveDoorChat(binding, chat, sources)`.
The channel currently serves chat and approval operations.
Electron and Playwright are optional peers and neither is imported by these entries.

## Read semantics

- The cursor is an exclusive position within the logical turn. Events are incremental.
  Text is cumulative. Only assistant text, activity kinds and state changes are returned.
- Interrupted turns report `pending: true`. The existing approval relay owns resume.
  The original receipt stays valid through resume and saved checkpoint replacements.
- Silence, EOF, a dropped connection and a stop request leave `done` false. Settlement
  requires evidence of success, failure or cancellation. A durable AG-UI follower owns
  the outcome even if a delivery segment has finished.
- `stop({ runId })` asks the current execution to stop. `close()` releases observation
  and in-memory history. It sends no Stop request.

## Mount and connect

The host imports the listener and registry ports at its composition root. Pass either a
Node chat adapter or a renderer channel as `target`. A supplied Node chat takes precedence.
Node and renderer approvals are combined.

```ts
import { startMcpHttpToolServer } from '@jini-ai/mcp';
import { publishDoor } from '@jini-ai/sidecar';
import { mountAgentDoor, createApprovalRegistry } from '@jini-ai/agent-door';

const cards = createApprovalRegistry('workspace');
const door = await mountAgentDoor({
  appId, dev, chat, approvals: [cards], startMcpHttpToolServer, publishDoor,
  env: process.env,
});
// At shutdown
await door.close();
```

`enabled` defaults to the host's build flag `dev`. Pass `enabled: false` to disable
development access. The process must also opt in. Development hosts (`dev: true`)
opt in automatically unless `NODE_ENV=production`. Otherwise the process must set
`JINI_AGENT_DOOR=1`, even with `enabled: true`. Never set this variable in release builds.
Pass `env: process.env` at the host entry as shown above. Without an environment
map the mount stays disabled. A disabled mount leaves the supplied adapters with
the caller.

The default audit is silent in production. Elsewhere it logs only the tool name,
success flag and elapsed milliseconds.
Pass `audit(event)` to send those fields to the host's log.

Launch `jini-mcp door --app <id>` as the MCP client's stdio command under the same
OS user. IDs start with an ASCII letter or digit and may contain letters, digits,
dots, underscores and hyphens, up to 128 characters. The shim discovers one launch
through `~/.jini/doors/<id>.json` (POSIX directory 0700, file 0600). Restart the shim
after restarting the host. Keep the file private. The bearer authorizes local tool
calls and never belongs in arguments, logs or client configuration.

The Streamable HTTP listener accepts authenticated requests on its exact loopback
authority and rejects browser Origins. Use `chat.list`, `chat.send`, `chat.read`
(up to 60 seconds per wait) and `chat.stop` with the same inputs as the chat adapter.
`approvals.list` optionally filters on `runId`. Pass the returned opaque ID, one
offered decision and optional checkbox IDs as `picks` to `approvals.answer`.

## Card lifetimes

Register the card when it appears. Call the returned disposer on dismissal,
replacement or unmount. Pass only display-safe text, choices and checkbox IDs.
The original answer callback retains the owner, window, tokens and validation logic.

```ts
const dispose = cards.register({
  runId, title, choices: ['allow', 'deny'], humanOnly: true, expiresAt,
}, ({ decision }) => relay.answer({ exchangeId, allow: decision === 'allow' }));
```

The Node and browser entries also export `registerSurfaceExchange`,
`registerBoundConfirmation`, `registerAgUiInterrupt`, `registerAgUiCard`,
`registerConfirmationDocument` and `registerConfirmDialog`. Each accepts
`{ registry, card, ... }` and the corresponding existing objects. A batch
`submit` grants only the checked IDs. A custom `ApprovalSource` must use a new
local ID for each presentation and enforce live ownership when it receives an answer.

`humanOnly: true` and `agentMayConfirm: false` block automation. Only a development
build with `testProfile: true` or `JINI_AGENT_DOOR_TEST_PROFILE=1` in the supplied
host environment may answer those cards. Keep this setting in isolated test profiles.
Production ignores both authorizations even if explicitly enabled.

## Phone tools in development

Pass `phone: {}` to the Node mount above. The existing door gate applies. Phone tools also
require `dev: true` and a non-production environment. Omit `phone` to expose no device tools.
No renderer bridge, application instrumentation or additional npm package is required.
The main use case is opening a Metro project in Expo Go and driving its UI.
`@jini-ai/agent-door/phone` works at the device level with any foreground app,
including development builds. Before opening an `exp://` or `exps://` link,
`phone.open_url` checks for Expo Go on the selected device. If it is missing,
the tool returns `expo_missing` with the device ID and installation steps.
Use a test device and treat screenshots, typed text, view labels and device logs as sensitive.

- Install Maestro CLI for taps, typing, swipes and hierarchy reads on both platforms.
- For iOS, install Xcode and an iOS simulator runtime.
  Physical iPhones are listed as unsupported because WebDriverAgent requires signing.
- For Android, install SDK Platform-Tools. Install Android Emulator and create an AVD for cold boots, or authorize USB or wireless
  debugging on the phone.
- For Expo links install Expo Go first. Run `npx expo start` and press **i** or **a**
  for the simulator or emulator. On physical Android install Expo Go from Google Play.

`phone.list` returns device IDs, platform, kind, state and support details. Other calls take
an optional `deviceId`. Without one the door prefers a running target. A second request
to boot a cold target reuses the simulator or emulator already started by this mount. Commands queue
per device. Only a door-started simulator or emulator is shut down on idle, close or process exit.

| Tool | Other arguments and result |
| --- | --- |
| `phone.open_url` | `url` with scheme exp, exps, http or https |
| `phone.screenshot` | MCP PNG image |
| `phone.read` | Ordered elements with label, role and bounds |
| `phone.tap` | `x` and `y` or exact label `text` |
| `phone.type` | `text` for the focused field |
| `phone.swipe` | `from` and `to` points with x and y, optional `durationMs` (300 default) |
| `phone.logs` | `lines` defaults to 200, maximum 2000. Optional `sinceMs` is Unix epoch milliseconds. iOS searches one minute by default and at most an hour. |

Use coordinates from the hierarchy in device units. Set `phone.idleMs` (default 600000),
`phone.timeoutMs` (per command, default 20000, emulator startup 60000), or override PATH lookup with
`phone.binaries` keyed by `adb`, `emulator`, `xcrun` or `maestro`. Supply a custom
`phone.backend` implementing `PhoneBackend` from `@jini-ai/agent-door/phone`
to replace the drivers. A backend must claim only boots it initiated.

### Release checklist

Run `scripts/phone-smoke.mjs` only at release time. Keep real-device checks out of
routine CI and development loops. Tests use simulated command responses.

Check both an iOS simulator and an Android target. From `packages/agent-door` with dependencies installed,
run `node --import tsx scripts/phone-smoke.mjs` to list targets. Then run, for example,

```sh
node --import tsx scripts/phone-smoke.mjs emulator-5554 exp://192.168.1.5:8081
```

Substitute your device ID and reachable Metro URL. The URL is optional. A third argument
taps that label after opening. The smoke checks the hierarchy, PNG signature and log
limit, prints counts and closes its session even on failure.
