# AG-UI adapter

AG-UI 1.0 is the default assistant-client and chat-pane wire protocol. `@ag-ui/core` 1.0.4
ships as a regular dependency. The adapter uses official event schemas; the default agent uses
fetch and validates SSE events. Hosts can inject fetch or override `createAgent` for an SDK.
Hosts still own the HTTP endpoint, authentication and encoder. No HTTP framework is required.
See [host setup](../../../README.md#default-ag-ui-transport) and the CMS host's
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

## Batched approvals and action choices

These cards are opt-in for a live turn. A server groups related actions explicitly, supplies a
unique card ID and names every target. Park the card and its host continuation with
`createAgUiResumeRegistry().parkCard(...)` before emitting `segment.approval({ card })` from
`createAgUiTextSegment`. If parking fails, do not emit an answerable card. Each card is a single
AG-UI `confirmation` interrupt with `metadata.approvalCard`, separate from legacy boolean
confirmations and MCP-UI exchange cards. Separate pauses and separate runs are never auto-merged.

Opt in with both `acceptApprovalCard` and `onApprovalCard` on `createAgUiLiveTurn` (or the existing
confirmation session). Feed the received card to `ApprovalCard`, `MessageRow.approvalCards`, or
`ChatPane.approvalCardsByMessageId`. Bind `onAnswer` to `turn.answerCard`. When the live callback
clears, revoke its answer callback. A host can retain a submitted card component under the same
key for its one-line receipt. Import `@jini-ai/chat/react/styles/reference.css` for the white
background, thin yellow bar and black text, or style the `jini-approval-*` classes and override the
`--jini-chat-approval-card-*` variables in host CSS.

One fresh resume segment carries one payload for the entire card. For a batch that payload is
`{ kind: 'batch', decisions: [{ id, decision: 'allow' | 'deny' }, ...] }`. For a choice it is
`{ kind: 'choice', value }`. Approve all explicitly submits `allow` for every named action.
`claimCard` requires the verified user owner and matching thread, parent run and card ID. It rejects
missing, duplicate, foreign or invalid answers without consuming the right. Stop uses the normal
`cancelled` status. Apply decisions against the server-bound continuation, not against arbitrary
client-supplied targets. HTTP acceptance acknowledges the decision, not completion of the action.

For model visibility, project `registry.readCardContext({ ownerKey, threadId, parentRunId })` into
the host's model context using the verified scope, for example as an AG-UI context entry. It
contains only live card IDs, targets and options. It carries no continuation, owner key or tool.
Only the user-facing resume route should call `claimCard`. Never publish that route or answer port
as an agent tool, and keep it outside the pages controlled by browser tool bindings.

To include an accepted decision in a trace, pass `{ audit: { actorId, record } }` as the second
argument to `claimCard`. Take `actorId` from the authenticated request. The callback receives the
card, thread and parent run IDs, the actor, the registry timestamp in milliseconds, and the
accepted decision. Free-form answers are recorded as `{ kind: 'custom' }`.

### MCP elicitation mapping

Choice cards use the [form-mode elicitation schema](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation#requested-schema)
subset with `type: "object"`, exactly one required string property, and either `enum` or ordered
`oneOf` entries with `const` and `title`. A plain enum string is both the option's label and value.
For `oneOf`, the title displays and the const returns unchanged. A property title and description
become the question label and help. The first item is marked recommended. A schema default is not
preselected because neither a recommendation nor a default is a user's decision.

`readApprovalChoiceSchema` returns the property name as `field`. For a strict choice,
`{ action: 'accept', content: { [field]: answer.value } }` is the corresponding elicitation reply.
Use `allowCustom: true` on the card (outside `requestedSchema`) only for hosts that can accept a
free-form answer. An arbitrary custom value is not valid against a closed MCP enum. With custom
enabled, three preset choices plus the last checkbox fit the four-option cap. Otherwise four
preset choices fit. Oversize cards are rejected, not truncated. This mapping does not add an MCP
elicitation transport handler or capability advertisement.
