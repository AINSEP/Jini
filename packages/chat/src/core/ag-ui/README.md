# AG-UI adapter

AG-UI 1.0 is the default assistant-client and chat-pane wire protocol. `@ag-ui/core` 1.0.4
ships as a regular dependency. The adapter uses official event schemas; the default agent uses
fetch and validates SSE events. Hosts can inject fetch or override `createAgent` for an SDK.
Hosts still own the HTTP endpoint, authentication and encoder. No HTTP framework is required.
See [host setup](../../../README.md#default-ag-ui-transport) and Tovu's
`apps/website/src/server/runtime/composition/modules/assistant-ag-ui.ts` for reference composition.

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
- `/transports/ag-ui` offers the SDK-neutral run client with a default fetch agent and opt-in approval composition.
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

`/transports/ag-ui` exports `createAgUiConfirmationSession` for a live logical turn whose host
addresses cards by interrupt ID rather than admin exchange metadata. It composes the existing
validated confirmation reader, empty resume-input builder and first-answer latch. Supply the
attachment/Stop signal, fresh ID factory, resume/cancel ports, host card validation and live card
receiver. The host still owns challenge field bounds, public copy, identity, HTTP and refusal
handling; this session neither authorizes execution nor supplies a route.

Open one confirmation segment for each actual `{ threadId, runId }`. Pass SDK-validated live
frames through the browser-delivery observer first, then this observer before transcript handling.
`pass` continues to the host's existing event handler; `parked` consumes the terminal and keeps the
logical turn busy; `invalid` requires the host to fail and settle the turn; `closed` consumes late
events. Only a matching confirmation after the segment's own start can park a card. The host's
ordinary custom-event filtering remains necessary. Approval data never belongs in saved events.

The host maps its live card's challenge ID to `session.answer({ interruptId, allow })`. The first
answer wins, including reentrant or duplicate clicks and Stop races. `ports.resume({ input })`
starts a fresh segment on the same logical turn and resolves on HTTP acceptance, while the host
continues reading through the existing fetch agent. The resume has no messages, tools or context.
A false acceptance has already been reported by the host; a thrown failure calls `onResumeError`
once while still live, for the host to report/settle with safe copy. Neither path retries an answer.

Close both segment handles on EOF/error/disconnect, even after a parked interrupt. Closing a
confirmation segment preserves its pending answer right. Replacing a segment revokes unanswered
old cards; an already claimed latch stays available for duplicate clicks until the next card.
Reused interrupt IDs cannot open another answer right. Abort or `stop({})` revokes the session and
issues one best-effort cancelled resume only if no answer won yet. The host's cancel port must
retain identity and use an independent request without the aborted attachment signal. Cancellation
delivery is not awaited and server expiry remains the fallback denial. On ordinary final settlement,
call `dispose({})` instead; it clears the live card without posting cancellation. Dispose the
browser binding there too. Never feed saved transcripts or durable replay into either binding.

Existing entry points and legacy pause-store calls remain supported. An empty, non-aborted start
rejects with the P26 retry sentence. Connectors that opt into the approval run client can inject
separate copy for a started run that successfully completes without a transcript.

For live, non-durable visitor turns, `/transports/ag-ui` also exports `createAgUiLiveTurn`.
It composes the fetch agent, shared text reduction, browser delivery and confirmation session
above into one logical-turn lifecycle. Create one per sent user message, supply the attachment
signal and explicit idle/approval durations, then call `turn.startSegment({ input })` once with
the actual initial wire input. The returned `accepted` promise reports the first HTTP acceptance;
`completed` reports delivery completion for that segment. Awaiting `completed` after a pause
does not mean that the logical turn has finished. Initial concurrent/reused segment IDs and
foreign-thread replacements are refused without another request. No request is retried.

Optional `browser` ports are the existing tool-name/argument-limit/delivery ports without a
signal. Optional `confirmation` ports retain minting, bounded card validation, live presentation
and independent cancellation; the runner supplies the same-turn resume and failure handling.
Map card clicks to `turn.answer({ interruptId, allow })`. The runner opens both live observers
for every resume automatically, observes browser delivery first, and preserves deduplication,
original resume parentage and the first answer's promise. It closes the paused response body
without stopping the turn. No parked response socket is needed to keep the card answerable.

`ports.headers({ signal })` acquires page/identity headers; the host still decides whether a
failed optional attachment may fall back to no page headers. `ports.request({ input, headers,
signal })` supplies the actual POST, exact negotiated Accept header, route and same-origin
credentials. Stop races header acquisition and checks the signal before calling that POST.
Header/request/refusal work that ignores the signal cannot keep the segment pending after Stop;
an HTTP response returned after Stop has its unread body cancelled. The runner cannot undo an
already sent POST or terminate arbitrary host work that ignores cancellation.

HTTP refusals go through `ports.refusal({ response, signal })` before any SSE framing. The host
must validate/sanitize the body; thrown refusal parsing failures retain the refusal classification.
`ports.onFailure({ failure })` receives one private diagnostic descriptor. Request, stream,
refusal and run-error details must be classified, redacted and translated by the host. `no-reply`,
`incomplete`, `invalid-interrupt` and `timeout` are distinct categories without public wording or
retry/admission policy. `ports.onDone({ outcome, events, result? })` settles once. Events contain
only reduced text; custom events, reasoning, tools, executable envelopes and approval data never
enter that transcript. Failed partial text must not be persisted as a successful answer. The
terminal result is live-only host data, separate from events, for deferred navigation policy.
Host notification callbacks must be synchronous and must not throw.

Idle starts before header acquisition and resets on nonempty bytes, including heartbeats and
split frames. A parked card uses `min(approvalTimeoutMs, idleTimeoutMs)` instead; opening resume
headers does not renew it. HTTP acceptance restores byte-based idle. An EOF without a matching
terminal fails once, while approval EOF preserves the logical turn. Late callbacks stay inert.
Settlement revokes bindings and closes the reader without waiting for the server to close it.

Call `turn.stop({})` for explicit Stop; attachment abort also stops this live turn.
`ports.onStop({})` runs first so the host can snapshot original cancellation headers and retire
page claims/queued effects. The runner then aborts the confirmation binding, allowing its latch
to send one independent cancelled resume, and settles without waiting for cancellation delivery.
An already chosen allow/deny keeps its choice. Ordinary success/failure disposes bindings without
sending cancellation. On final settlement the host removes active-run bookkeeping and releases
deferred page work only under its existing outcome/navigation policy. Durable detach, canonical
run acceptance, recovery/status and billing remain with the existing durable run/session ports;
do not use this live runner to interpret a durable detach as Stop.
