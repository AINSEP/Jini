# Daemon source map

| Capability | Source |
| --- | --- |
| Trusted live chat identity | [Run input contract](src/agent-executor/contracts.ts), [launch admission](src/agent-executor/launch.ts), and [live chat registry](src/agent-executor/live-chat/registry.ts) |
| Process reuse and shutdown regression test | [Executor live chat tests](src/agent-executor/__tests__/warm-claude.test.ts) |

The executor uses the trusted identity supplied by its host through `liveChat` or the legacy `warmChat` alias. Native session IDs control CLI creation and resumption. A run without a live chat identity uses the ordinary per-turn path.

The live-chat registry binds the Codex app-server wire through the runtime
port. It transfers the initial staged home to process lifetime and makes the
next staged home available before the owner prompt for tool configuration reload.
