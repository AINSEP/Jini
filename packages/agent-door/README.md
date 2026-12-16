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
