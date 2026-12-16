# @jini-ai/agent-door

Observe one host's logical chat turns from Node or a renderer. The package accepts the
existing host or transport and keeps its own in-memory read cursors. It opens no listener.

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

The channel types cover the planned operations. Only chat dispatch is implemented here.
Platform drivers, approval handling, authentication, discovery and MCP are separate units.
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
