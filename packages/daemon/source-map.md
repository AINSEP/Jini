# Daemon source map

| Capability | Source |
| --- | --- |
| Local live chat identity defaults | [Run input contract](src/agent-executor/contracts.ts), [launch admission](src/agent-executor/launch.ts), and [live chat registry](src/agent-executor/live-chat/registry.ts) |
| Process reuse and shutdown regression test | [Executor live chat tests](src/agent-executor/__tests__/warm-claude.test.ts) |

The executor derives a live chat identity for local single-principal runs using `cwd` as the workspace, `resumeSessionId` or `newSessionId` as the chat, and `local-owner` as the principal. Explicit chat identities take precedence. Hosted callers supply their own trusted identity. Runs with no conversation ID use a fresh process and log `LIVE_CHAT_NO_CONVERSATION_ID` once per executor. Derived sessions follow the registry's normal reuse and shutdown paths.

The live-chat registry binds the Codex app-server wire through the runtime
port. It transfers the initial staged home to process lifetime and makes the
next staged home available before the owner prompt for tool configuration reload.
