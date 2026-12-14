---
"@jini-ai/daemon": minor
"@jini-ai/mcp": minor
"@jini-ai/protocol": minor
"@jini-ai/core": minor
"@jini-ai/http-kit": minor
"@jini-ai/chat": minor
"@jini-ai/agent-runtime": patch
---

Add "Always on" chat sessions for every agent, through the new `liveChats` executor option. `warmClaude` stays as a deprecated alias with its 0.7.19 behaviour.

New, additive:

- `live_chat_status` is a new agent event in `@jini-ai/protocol`. It reports each chat's process as `awake`, `asleep`, `busy` (the shared pool is full) or `unavailable`, along with how peers are handled (`gated` or `record-only`), the chat's peer `address`, and a `reason`. A host that switches on event `type` should ignore types it does not know.
- `@jini-ai/core` adds the live-chat contracts. `@jini-ai/http-kit` adds `defineCloseLiveChatRoute`. `@jini-ai/chat` adds the "Always on" setting (`ChatAlwaysOnPort`). `@jini-ai/mcp` adds `createMailboxInbox`, the daemon's side of the local peer mailbox.

Behaviour changes for `liveChats` hosts:

- **Overlapping messages queue.** A message sent while the agent is still answering waits for that answer, then runs on the same process. It no longer fails. A cancel ends the wait with `LIVE_CHAT_CANCELLED`. Queued messages run one at a time, in the order they reach the chat. A second bind on a busy process is refused with the new `LIVE_CHAT_BUSY`.
- **Error codes are `LIVE_CHAT_*`.** The codes are `LIVE_CHAT_CONFIG_MISSING`, `LIVE_CHAT_CHANGED`, `LIVE_CHAT_CLOSED`, `LIVE_CHAT_PEER_ACTIVE`, `LIVE_CHAT_CONTROL_REFUSED`, `LIVE_CHAT_TOOL_SERVER_FAILED`, `LIVE_CHAT_CANCELLED`, `LIVE_CHAT_LAUNCH_FAILED` and `LIVE_CHAT_BUSY`. The run fails with `AGENT_SPAWN_FAILED`, and the code is appended to its message.
- **Peer addresses no longer include the agent id.** A chat keeps its address when it switches agents. For this release only, the 0.7.19 address is also held as an alias in the local peer mailbox, and mail sent to it reaches the chat. If another session holds the old name, the alias is skipped with a warning. Peers should take the new address from `list_peers`. Claude Code's own `--name` plane takes a single name, so it carries only the new one.
- **Peer mail is not lost when a turn fails.** Mail read into a prompt goes back to the chat's queue unless the prompt reached the agent. This covers a refused admission, a cancel, a closed or changed chat, and a failed spawn. The mail is delivered once, on the next message that does reach the agent.
  - Mail already claimed by a turn is dropped from the queue when the chat is closed or Always on is turned off. It stays in the PeerTurnStore as 'received'.
  - Order can flip when a turn is cancelled after claiming mail. The claimed mail goes back to the front of the queue, but mail that arrived later may already have reached the agent through another turn.
- **Who can reach a chat.** `liveChats.allow` still defaults to `true`. The local peer mailbox is per OS account and knows only names, so every process of that account can list and message every chat on it. A hosted multi-tenant host must set `liveChats.allow: false`. A host that serves several principals should also set `liveChats.multiPrincipal: true`. The daemon then warns at startup while `allow` is on, and otherwise warns the first time a second principal turns Always on. The daemon drops, acknowledges and logs mail between two of its own chats that belong to different principals. It can not check senders outside the daemon, such as a terminal session.
- **Older mailbox servers and sleeping chats.** A 0.7.19 `@jini-ai/mcp` server on the same account counts sleeping chats' leases against its 128-peer cap. Moving them to a separate table would make those servers report sleeping chats as offline, so they stay in `peers`. Upgrade every mailbox server on the account if the cap is reached.
- **Mailbox rows are validated harder.** A row whose `automatic` flag is not 0 or 1 is dropped and marked handled, like any other invalid row.

`warmClaude` (deprecated) keeps 0.7.19 behaviour:

- A message sent while Claude is still answering fails at once with "Claude is still answering in this chat. Wait for it to finish and try again." It does not queue.
- Errors keep their `WARM_CHAT_*` codes and text. Codes 0.7.19 did not have (`CHANGED`, `CLOSED`, `BUSY`, `CANCELLED`) map to `WARM_CHAT_LAUNCH_FAILED`. Any other failure, such as a missing Claude CLI, keeps 0.7.19's "Claude could not open a private chat…" text. The one difference is that every warm-chat failure now ends with its code in brackets.
