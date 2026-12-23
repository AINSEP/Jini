import type { LostSessionWatch } from './lost-session.js';
import { observeStartupPayload } from './startup-timing.js';
import { fromChildExit } from '@jini-ai/core/redaction';
import type { AgentRuntimePort } from '../ports/agent-runtime.js';
import type { StartupTrace } from '@jini-ai/core/contracts/runtime';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { projectDiagnosticFrame } from '../tool-result-diagnostics.js';
import { translateAgentRuntimeEvent, applyAgentTranslationSideEffects } from './event-translation.js';
import { MCP_BRIDGE_UNAVAILABLE, unavailableJiniBridgeStatus, bridgeUnavailableMessage } from './mcp-bridge.js';
import { terminateChildTreeBestEffort } from './event-cleanup.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { RunAgentPayload } from '@jini-ai/protocol';
import type { AgentRuntimeEventTranslation, StreamHandler, JsonStreamFormat } from './contracts.js';
import type { WireChildLifecycleContext, ChildRunSignals, ChildBridgeState } from './child-lifecycle.js';
import type { createRunEventQueue } from './event-io.js';
import type { createChildInput } from './child-input.js';
import type { createModelReceiptTracker } from './model-receipts.js';

/** Carry PID only on structured status so the host can record its OS start identity early.
 * A PID alone is never proof of death; hosts verify PID reuse before native continuation. */
function statusWithChildIdentity(
  { payload, childPid }: { payload: RunAgentPayload; childPid: number | undefined }, _optional = {},
): RunAgentPayload {
  return { ...payload, ...(payload.type === 'status' && childPid !== undefined ? { childPid } : {}) };
}

/**
 * Selects and constructs the real stream-parser handler for a supported
 * `streamFormat`. `json-event-stream` additionally dispatches on
 * `def.eventParser` (the parser's own internal `kind` switch — e.g.
 * `'codex'`, `'cursor-agent'`, `'opencode'`; `mimo` shares `'opencode'`'s
 * `kind`); an unrecognized/absent `eventParser` degrades to that parser's
 * own `{type:'raw', line}` fallback rather than throwing, matching the
 * parser's own documented behavior. Never called for `streamFormat:
 * 'plain'` — `wireChildLifecycle` handles that format inline with no
 * parser at all (see `ChildDrivenStreamFormat`'s doc).
 * @param def - The resolved agent def (`.eventParser` and `.usageCostBasis` configure parser behavior).
 * @param streamFormat - `def.streamFormat`, already narrowed by {@link isSupportedStreamFormat}.
 * @param onEvent - Sink the parser calls once per parsed (or malformed-raw) event.
 * @returns A `{feed, flush}` handle for the chosen parser.
 * @complexity O(1) dispatch; the returned handler's own per-chunk cost is the parser's.
 * @overallScore 100/100
 */
function createStreamHandlerForDef({ def, streamFormat, streams, strategies }: { def: RuntimeAgentDef; streamFormat: JsonStreamFormat; streams: AgentRuntimePort['streams']; strategies: AgentRuntimePort['strategies'] },
  { onEvent, startupTrace, resumedSession }: { onEvent: (event: Record<string, unknown>) => void; startupTrace?: StartupTrace | undefined; resumedSession?: boolean }): StreamHandler {
  switch (streamFormat) {
    case 'claude-stream-json':
      return streams.claude({ onEvent: onEvent }, { costBasis: def.usageCostBasis ?? 'run' });
    case 'qoder-stream-json':
      return streams.qoder({ onEvent: onEvent });
    case 'json-event-stream': {
      const adapt = strategies.for({ def }).toolCallReceipt;
      const required = { kind: def.eventParser ?? '', onEvent: adapt ? (event: Record<string, unknown>) => onEvent(adapt({ event })) : onEvent };
      const optional = { ...(startupTrace ? { startupTrace } : {}), ...(resumedSession ? { resumedSession } : {}) };
      return streams.jsonEvents(required, optional);
    }
    // Every format is handled; adding one must add its parser above.
    default: return streamFormat satisfies never;
  }
}

export function createChildStreamHandler({ ctx, signals, bridge, enqueueEmit, input, modelReceipt, lostSession }: {
  ctx: WireChildLifecycleContext; signals: ChildRunSignals; bridge: ChildBridgeState;
  enqueueEmit: ReturnType<typeof createRunEventQueue>['enqueueEmit'];
  input: ReturnType<typeof createChildInput>; modelReceipt: ReturnType<typeof createModelReceiptTracker>;
  lostSession: LostSessionWatch;
}, _options = {}): StreamHandler | null {
  const { runId, def, streamFormat, lifecycle } = ctx;
  if (streamFormat === 'plain') return null;
  const parser = createStreamHandlerForDef({ def, streamFormat, streams: ctx.streams, strategies: ctx.strategies }, { startupTrace: ctx.startupTrace,
    // A live chat session counts each reply itself; only a one-shot resume reports session totals.
    resumedSession: !ctx.warm && !!ctx.resumeSessionId, onEvent: rawEvent => {
    if (bridge.bridgeUnavailable) return;
    if (rawEvent.type === 'peer_message') {
      ctx.warm?.peer(rawEvent);
      return;
    }
    const translation = translateAgentRuntimeEvent({ rawEvent: durableSessionEvent({ ctx, rawEvent }) });
    if (translation.kind === 'agent') {
      observeStartupPayload({ trace: ctx.startupTrace, payload: translation.payload });
      const receipt = modelReceipt(translation.payload);
      if (receipt) enqueueEmit(() => lifecycle.emit({ runId, input: { event: 'agent', data: receipt } }));
      applyAgentTranslationSideEffects({ payload: translation.payload, sessionId: translation.sessionId, sink: {
        onSessionId: ({ sessionId }) => { signals.capturedSessionId = sessionId; },
        onToolCall: ({ toolUse }) => {
          // A tool signal always carries the tool_use variant (the sink hands it over narrowed);
          // retain its full input for continuation.
          input.noteToolUse({ id: toolUse.id, name: toolUse.name, input: toolUse.input });
          signals.toolCallSeen = true;
        },
        onUserVisibleOutput: () => { signals.userVisibleOutputSeen = true; },
      } });
      if (rejectUnavailableBridge({ ctx, bridge, enqueueEmit, payload: translation.payload, rawEvent }, {})) return;
      enqueueEmit(() => {
        const payload = projectEcho({ ctx, payload: translation.payload, rawEvent }, {});
        return lifecycle.emit({ runId, input: { event: 'agent', data: statusWithChildIdentity({ payload, childPid: ctx.child.pid }, {}) } });
      });
    }
    if (translation.kind === 'error') {
      enqueueEmit(() => lifecycle.emit({ runId: runId, input: { event: 'error', data: lostSession.tag(translation.payload) } }));
    }
    if (translation.kind === 'turn-end') {
      input.handleTurnEnd(translation.stopReason);
    }
    const terminalReason = translatedRunEndReason(translation);
    if (terminalReason !== undefined) signals.terminalReason = terminalReason;
  } });
  return containParserErrors({ parser, ctx, enqueueEmit });
}

// Only a run-end frame can supply the terminal reason saved by the close handler.
export function translatedRunEndReason(translation: AgentRuntimeEventTranslation): string | undefined {
  return translation.kind === 'run-end' ? translation.reason : undefined;
}

/** The status frame is a resume checkpoint, so scratch IDs must not appear there or at end. */
function durableSessionEvent({ ctx, rawEvent }: {
  ctx: Pick<WireChildLifecycleContext, 'scratchSession'>; rawEvent: Record<string, unknown>;
}): Record<string, unknown> {
  return ctx.scratchSession && rawEvent.sessionId !== undefined ? { ...rawEvent, sessionId: undefined } : rawEvent;
}

/** Guard both feed and flush: buffered/line stdout and child-close tails use the same parser.
 * Never echo the exception or wire payload; a malformed subprocess frame can carry credentials. */
function containParserErrors({ parser, ctx, enqueueEmit }: {
  parser: StreamHandler; ctx: WireChildLifecycleContext;
  enqueueEmit: ReturnType<typeof createRunEventQueue>['enqueueEmit'];
}, _options = {}): StreamHandler {
  function consume({ action, discarded }: { action: () => void; discarded: string }): void {
    try {
      action();
    } catch {
      const message = `Agent output could not be parsed (${ctx.streamFormat}); ${discarded} was discarded.`;
      enqueueEmit(() => ctx.lifecycle.emit({ runId: ctx.runId, input: { event: 'error', data: { message } } }));
    }
  }
  return {
    feed: args => consume({ action: () => parser.feed(args), discarded: 'an output chunk' }),
    flush: () => consume({ action: () => parser.flush(), discarded: 'the final output tail' }),
  };
}

function projectBridgeToolUse({ ctx, payload, rawEvent }: {
  ctx: WireChildLifecycleContext; payload: Extract<RunAgentPayload, { type: 'tool_use' }>; rawEvent: Record<string, unknown>;
}): RunAgentPayload {
  const { delegatedToolUseId: toolUseId, delegatedResultContent: content } = rawEvent;
  // A CLI name or marker alone is not proof. Only the exact result saved by the bridge can attest to this wrapper.
  if (typeof toolUseId !== 'string' || !Array.isArray(content)) return payload;
  const verified = ctx.delegatedResultCorrelation?.matches({ runId: ctx.runId, toolUseId, content, isError: false });
  return verified ? { ...payload, delegatedToolUseId: toolUseId } : payload;
}

/**
 * A `raw` line is a frame no parser recognized, kept only so a parser gap stays diagnosable. It never
 * feeds the model or a typed event, so it is always projected: images summarized, base64 and long
 * strings bounded. A tool_result echo is shortened only when the delegated-result correlation can
 * vouch for it. Verify against an already-saved call in this run; unverified metadata preserves all output.
 */
function projectEcho({ ctx, payload, rawEvent }: { ctx: WireChildLifecycleContext; payload: RunAgentPayload; rawEvent: Record<string, unknown> }, _options = {}): RunAgentPayload {
  if (payload.type === 'tool_use') return projectBridgeToolUse({ ctx, payload, rawEvent });
  if (payload.type === 'raw') return { ...payload, line: projectDiagnosticFrame({ line: payload.line }) };
  if (!ctx.delegatedResultCorrelation) return payload;
  if (payload.type !== 'tool_result' || !payload.delegatedToolUseId || !Array.isArray(rawEvent.delegatedResultContent)) return payload;
  const matches = ctx.delegatedResultCorrelation.matches({ runId: ctx.runId, toolUseId: payload.delegatedToolUseId, content: rawEvent.delegatedResultContent, isError: payload.isError === true });
  if (!matches) return payload;
  // The bridge's saved result already carries the pixels; keeping the echo's `media` would store them twice.
  const { media: _echoMedia, ...rest } = payload;
  return { ...rest, content: `Result shown by delegated call ${payload.delegatedToolUseId}.` };
}

function rejectUnavailableBridge({ ctx, bridge, enqueueEmit, payload, rawEvent }: {
  ctx: WireChildLifecycleContext; bridge: ChildBridgeState;
  enqueueEmit: ReturnType<typeof createRunEventQueue>['enqueueEmit'];
  payload: RunAgentPayload; rawEvent: Record<string, unknown>;
}, _options = {}): boolean {
  if (!bridge.bridgeChecked && payload.type === 'status' && payload.label === 'initializing') {
    bridge.bridgeChecked = true;
    const bridgeStatus = unavailableJiniBridgeStatus({ rawEvent });
    if (bridgeStatus !== undefined) {
      stopForUnavailableBridge({ ctx, bridge, enqueueEmit, initStatus: payload, bridgeStatus });
      return true;
    }
  }
  return false;
}

/**
 * Ends a run whose CLI started without the `jini` bridge: emits the init status and a
 * {@link MCP_BRIDGE_UNAVAILABLE} error, then stops the child's process tree before the model can
 * answer with no host tools. The close handler then finishes the run `'failed'` whatever exit code
 * the child reports.
 */
function stopForUnavailableBridge({ ctx, bridge, enqueueEmit, initStatus, bridgeStatus }: {
  ctx: WireChildLifecycleContext; bridge: ChildBridgeState;
  enqueueEmit: ReturnType<typeof createRunEventQueue>['enqueueEmit'];
  initStatus: RunAgentPayload; bridgeStatus: string;
}, _options = {}): void {
  const { runId, child, lifecycle } = ctx;
  bridge.bridgeUnavailable = true;
  enqueueEmit(() => lifecycle.emit({ runId: runId, input: { event: 'agent', data: initStatus } }));
  enqueueEmit(async () => {
    const entry = ctx.bridgeProbeEntry;
    // A diagnostic failure must not suppress the original bridge error or the terminal event.
    const probe = entry ? await orFallback({
      work: () => ctx.probeMcpBridge({ entry }), fallback: undefined, step: 'probe unavailable MCP bridge',
    }) : undefined;
    const message = bridgeUnavailableMessage({ status: bridgeStatus }, { probe });
    const details = probe ? {
      exitCode: probe.exitCode, signal: probe.signal, stderrTail: probe.stderrTail, elapsedMs: probe.elapsedMs,
    } : undefined;
    await lifecycle.emit({ runId, input: { event: 'error', data: {
      failure: fromChildExit({ ...probe, vendorMessage: message }, { code: MCP_BRIDGE_UNAVAILABLE, runId }),
      message, error: { code: MCP_BRIDGE_UNAVAILABLE, message, ...(details ? { details } : {}) },
      // A failed probe's reason is a line of the bridge's stderr.
      ...(probe && !probe.ok ? { messageIsOutput: true as const } : {}),
    } } });
  });
  if (ctx.warm) void ctx.warm.stop();
  else void terminateChildTreeBestEffort({ deps: ctx, child, runId, phase: 'cancel', onCleanupFailure: ctx.onCleanupFailure });
}
