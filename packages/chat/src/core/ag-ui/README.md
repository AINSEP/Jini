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

`/transports/ag-ui` also exports `createAgUiBrowserDelivery` and its host contract types. Create
one binding per logical turn, with the host's projected tool name, argument character limit,
attachment signal, and `deliver({ runId, action })` callback. The callback forwards to the existing
authorized frontend-session bridge; it must retain that bridge's claim/begin and execution checks.
No tool name, route, visitor identity, UI copy, or page driver is supplied by Jini.

Call `binding.beginSegment({ threadId, runId })` for the initial wire input and each approval resume.
Pass every SDK-validated live event to that segment's `observe({ event })` before transcript
reduction. A true return consumes tool frames (including results and rejected calls); route other
events through the host's existing text, confirmation, custom-event, and terminal handlers. Custom
events are never executable through this binding. Do not feed saved transcripts or durable replay
into it.

The segment waits for its matching `RUN_STARTED`, reconstructs only the allowed complete calls
through the shared bounded reducer, and validates `{ runId, invocationId, capabilityId, input }`.
The invocation ID must equal the tool-call ID. The first valid envelope pins the logical run; the
pin and delivered invocation IDs survive resumed segments. A repeated invocation is never handed
to the host twice, including after a host callback throws. This local delivery guard is not a
substitute for server authorization or durable deduplication.

Matching terminal frames close the segment, including confirmation interrupts. A replacement
segment closes the previous segment and discards partial arguments. Also call `segment.close({})`
on EOF, stream failure, or disconnect. Keep the binding across confirmation pauses, and call
`binding.dispose({})` on final logical-turn settlement or document replacement. Aborting the
attachment signal disposes it automatically. Disposed bindings cannot deliver through later
segments; closing a segment alone still permits an explicitly opened resume segment.

Existing entry points and legacy pause-store calls remain supported. An empty, non-aborted start
rejects with the P26 retry sentence. Connectors that opt into the approval run client can inject
separate copy for a started run that successfully completes without a transcript.
