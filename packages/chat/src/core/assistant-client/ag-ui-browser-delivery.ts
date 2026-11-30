import { EventType, type AGUIEvent } from '@ag-ui/core';
import { createAgUiToAgentTranslationState, translateAgUiEventToAgentEvent,
  type AgUiToAgentTranslationState } from '../ag-ui/event-reduction.js';

type Empty = Record<string, never>;

/** A delivery envelope is a request to the host's authorized page bridge, never authority itself. */
export interface AgUiBrowserInvocation {
  readonly runId: string;
  readonly action: {
    readonly invocationId: string;
    readonly capabilityId: string;
    readonly input: Record<string, unknown>;
  };
}

export interface AgUiBrowserDeliveryPorts {
  readonly toolCallName: string;
  readonly maxToolArgsChars: number;
  /** Revokes live delivery for this attachment; it does not cancel the host's durable run. */
  readonly signal: AbortSignal;
  /** The host still performs claim/begin and page authorization before executing anything. */
  readonly deliver: (required: AgUiBrowserInvocation, optional: Empty) => void;
}

export interface AgUiBrowserDeliverySegment {
  /** Accept only SDK-validated live events. True consumes tool frames before transcript reduction. */
  observe(required: { event: AGUIEvent }, optional?: Empty): boolean;
  /** Call on EOF, stream failure or disconnect to discard incomplete arguments. */
  close(required: Empty, optional?: Empty): void;
}

export interface AgUiBrowserDelivery {
  /** One instance per logical turn. Replacing a segment revokes the old segment immediately. */
  beginSegment(required: { threadId: string; runId: string }, optional?: Empty): AgUiBrowserDeliverySegment;
  /** Call on final turn settlement or document replacement; later segments stay inert. */
  dispose(required: Empty, optional?: Empty): void;
}

interface SegmentState {
  readonly threadId: string;
  readonly runId: string;
  readonly reduction: AgUiToAgentTranslationState;
  started: boolean;
  closed: boolean;
}

interface DeliveryState {
  readonly ports: AgUiBrowserDeliveryPorts;
  readonly delivered: Set<string>;
  logicalRunId?: string;
  segment?: SegmentState;
  disposed: boolean;
}

type ToolFrame = Extract<AGUIEvent, { type: EventType.TOOL_CALL_START | EventType.TOOL_CALL_ARGS | EventType.TOOL_CALL_END | EventType.TOOL_CALL_RESULT }>;

function toolFrame({ event }: { event: AGUIEvent }, _optional: Empty = {}): ToolFrame | undefined {
  switch (event.type) {
    case EventType.TOOL_CALL_START:
    case EventType.TOOL_CALL_ARGS:
    case EventType.TOOL_CALL_END:
    case EventType.TOOL_CALL_RESULT: return event;
    default: return undefined;
  }
}

function record({ value }: { value: unknown }, _optional: Empty = {}): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function readInvocation({ toolCallId, value }: { toolCallId: string; value: unknown }, _optional: Empty = {}): AgUiBrowserInvocation | undefined {
  const envelope = record({ value });
  if (!envelope || !toolCallId || envelope.invocationId !== toolCallId) return undefined;
  if (typeof envelope.runId !== 'string' || !envelope.runId.trim()) return undefined;
  if (typeof envelope.capabilityId !== 'string' || !envelope.capabilityId.trim()) return undefined;
  const input = record({ value: envelope.input });
  if (!input) return undefined;
  return { runId: envelope.runId, action: { invocationId: toolCallId, capabilityId: envelope.capabilityId, input } };
}

function closeSegment({ segment }: { segment: SegmentState }, _optional: Empty = {}): void {
  segment.closed = true;
  segment.reduction.toolCalls.clear();
}

function matches({ event, segment }: {
  event: { threadId: string; runId: string }; segment: SegmentState;
}, _optional: Empty = {}): boolean {
  return event.threadId === segment.threadId && event.runId === segment.runId;
}

function observeLifecycle({ event, segment }: { event: AGUIEvent; segment: SegmentState }, _optional: Empty = {}): void {
  if (event.type === EventType.RUN_STARTED && matches({ event, segment })) segment.started = true;
  if (event.type === EventType.RUN_ERROR) closeSegment({ segment });
  if (event.type === EventType.RUN_FINISHED && segment.started && matches({ event, segment })) closeSegment({ segment });
}

function deliverInvocation({ state, invocation }: { state: DeliveryState; invocation: AgUiBrowserInvocation }, _optional: Empty = {}): void {
  state.logicalRunId ??= invocation.runId;
  if (state.logicalRunId !== invocation.runId || state.delivered.has(invocation.action.invocationId)) return;
  // Record before crossing the host boundary: a throw or reentrant delivery is an uncertain effect,
  // never permission to submit the same invocation again. Server claim/begin remains authoritative.
  state.delivered.add(invocation.action.invocationId);
  state.ports.deliver(invocation, {});
}

function observeTool({ event, segment, state }: { event: ToolFrame; segment: SegmentState; state: DeliveryState }, _optional: Empty = {}): void {
  if (!segment.started || segment.closed || event.type === EventType.TOOL_CALL_RESULT) return;
  const [tool] = translateAgUiEventToAgentEvent({ event, state: segment.reduction });
  if (tool?.kind !== 'tool_use') return;
  const invocation = readInvocation({ toolCallId: tool.id, value: tool.input });
  if (invocation) deliverInvocation({ state, invocation });
}

function beginSegment({ state, threadId, runId }: {
  state: DeliveryState; threadId: string; runId: string;
}, _optional: Empty = {}): AgUiBrowserDeliverySegment {
  if (state.segment) closeSegment({ segment: state.segment });
  const segment: SegmentState = { threadId, runId, started: false, closed: state.disposed,
    reduction: createAgUiToAgentTranslationState({
      // This decoder receives only tool frames; custom data never reaches its reducer.
      customEventNames: { usage: '', status: '', extensionPrefix: '' },
    }, { acceptToolCall: ({ toolCallName }) => toolCallName === state.ports.toolCallName,
      maxToolArgsChars: state.ports.maxToolArgsChars }) };
  state.segment = segment;
  return {
    observe({ event }, _optional = {}): boolean {
      const tool = toolFrame({ event });
      if (state.disposed || segment.closed || state.segment !== segment) return Boolean(tool);
      observeLifecycle({ event, segment });
      if (tool) observeTool({ event: tool, segment, state });
      return Boolean(tool);
    },
    close(_required, _optional = {}): void { closeSegment({ segment }); },
  };
}

/** Decode live browser delivery across one logical turn's start and approval-resume segments.
 * Never feed saved/replayed transcripts here. Logical-run pinning and local deduplication contain
 * delivery mistakes; the host's page bridge owns identity, admission and execution permissions.
 */
export function createAgUiBrowserDelivery(
  ports: AgUiBrowserDeliveryPorts, _optional: Empty = {},
): AgUiBrowserDelivery {
  if (!Number.isSafeInteger(ports.maxToolArgsChars) || ports.maxToolArgsChars <= 0) {
    throw new RangeError('Browser tool arguments need a positive safe integer character limit');
  }
  const state: DeliveryState = { ports, delivered: new Set(), disposed: false };
  const dispose = (): void => {
    state.disposed = true;
    if (state.segment) closeSegment({ segment: state.segment });
    state.delivered.clear();
    ports.signal.removeEventListener('abort', dispose);
  };
  ports.signal.addEventListener('abort', dispose, { once: true });
  if (ports.signal.aborted) dispose();
  return {
    beginSegment({ threadId, runId }, _optional = {}): AgUiBrowserDeliverySegment {
      // A full RunAgentInput also has state; only segment ids may cross into private delivery state.
      return beginSegment({ state, threadId, runId });
    },
    dispose(_required, _optional = {}): void { dispose(); },
  };
}
