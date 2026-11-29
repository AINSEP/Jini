# AG-UI adapter

AG-UI is an opt-in wire protocol in `@jini-ai/chat`, not a new chat transport contract or run
engine. The adapter uses official event schemas. Hosts inject the official encoder or SDK
agent at composition time. Neutral chat imports do not load AG-UI, React, or an HTTP framework.

- `/core/ag-ui` projects and drains daemon events. The optional pause hook sees the card's own
  complete SSE record cursor before writing it. An accepted park writes the card, closes open
  messages, and emits a confirmation interrupt. A refused park streams the ordinary card.
- `/server/ag-ui` binds the encoder and sink and manages ordered text, custom events, and browser
  tool calls for one segment. Use `writer.writeEvent({ event })` to send an already projected
  frame. The host owns HTTP headers, disconnect, and response lifetime.
- `/server/ag-ui/resume` binds one-use interrupt rights to verified host owners. Capacity can be
  scoped separately from ownership. The registry owns timers, not approval I/O. The host can use
  the claimed state to follow a durable run or attach a new segment to a held call.
- `/server/ag-ui/run-input` parses start input and admits only portable durable launch fields.
  The host owns page-context validation, authority, and recovery.
- `/core/ag-ui/reduction` reduces the wire back to chat events. Executable, live-only tool bindings
  can opt into an allowlist and an incremental argument bound. They still validate tool payloads.
- `/transports/ag-ui` offers the existing SDK-neutral run client and opt-in approval composition.
  Request-aware observation happens before durable filtering. The durable follower, when present,
  still owns the transcript. `/core/assistant-client/ag-ui-approval-relay` exposes the standalone
  interrupt reader, resume builder, and one-answer latch.

Existing entry points and legacy pause-store calls remain supported. An empty, non-aborted start
rejects with the P26 retry sentence. Connectors that opt into the approval run client can inject
separate copy for a started run that successfully completes without a transcript.
