import { a2uiSurfaceIdOf } from '@jini-ai/protocol/a2ui';
import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';
import { isDelegatedWrapperToolName } from './tool-events.js';
import { toolPresentation } from './tool-presentation.js';

const SURFACE_NOUN = '(?:charts?|graphs?|dashboards?|visuali[sz]ations?|surfaces?)';
const SURFACE_CLAIM = new RegExp(
  `(?:^|[.!?]\\s+|\\n)\\s*(?:here (?:are|is)\\s+(?:the|your)\\s+${SURFACE_NOUN}\\b|I(?: have|'ve)?\\s+(?:rendered|displayed)\\s+(?:the|your)\\s+${SURFACE_NOUN}\\b)`,
  'im',
);

export const CLAIMED_SURFACE_INCOMPLETE = 'claimed_surface_incomplete';

/** Issued by the host once this call's surface was mounted in its intended destination. */
export interface SurfacePlacementReceipt {
  readonly runId: string;
  readonly toolUseId: string;
  readonly surfaceId: string;
}

export type ClaimedSurfaceOutcome = 'not-claimed' | 'complete' | 'incomplete';
type ToolUse = Extract<AgentEvent, { kind: 'tool_use' }>;

function isSurfaceRender(event: AgentEvent): event is ToolUse {
  if (event.kind !== 'tool_use') return false;
  const call = event.bridgeCall ?? toolPresentation(event);
  if (isDelegatedWrapperToolName(call)) {
    // A transport envelope names the actual tool in its payload.
    const input = call.input as { toolId?: unknown } | null | undefined;
    return input?.toolId === 'assistant_render_ui';
  }
  return call.name === 'assistant_render_ui' || /^mcp__.+__assistant_render_ui$/.test(call.name);
}

function renderedSurface(event: AgentEvent, renderIds: ReadonlySet<string>): string | undefined {
  if (event.kind !== 'tool_result' || event.isError || event.outcome === 'unknown') return undefined;
  if (!renderIds.has(event.toolUseId)) return undefined;
  return reportsSurfaceSent(event.content) ? event.toolUseId : undefined;
}

/** A normal transport result can carry a refused render. Require the tool's explicit success. */
function reportsSurfaceSent(content: string): boolean {
  try {
    const result = JSON.parse(content) as { rendered?: unknown; delivered?: unknown; renderStatus?: unknown } | null;
    // Unconfirmed was still sent; the host's own placement receipt is what proves it is on screen.
    return result?.rendered === true || (result?.delivered === true && result.renderStatus === 'unconfirmed');
  } catch {
    return false;
  }
}

/** Compare a surface claim to this attempt's successful call and trusted host placement. */
export function assessClaimedSurface({ runId, content, events, placements = [], claimed }: {
  runId: string;
  content: string;
  events: readonly AgentEvent[];
  placements?: readonly SurfacePlacementReceipt[] | undefined;
  /** Hosts with structured intent can override the default prose detector. */
  claimed?: boolean | undefined;
}): ClaimedSurfaceOutcome {
  if (!(claimed ?? SURFACE_CLAIM.test(content))) return 'not-claimed';
  const renderIds = new Set(events.filter(isSurfaceRender).map(event => event.id));
  const successful = new Set(events.map(event => renderedSurface(event, renderIds)));
  const surfaceIds = new Set(events.map(event =>
    event.kind === 'ext' && event.name === 'a2ui' ? a2uiSurfaceIdOf({ message: event.data }) : undefined));
  const placed = placements.some(receipt =>
    receipt.runId === runId && successful.has(receipt.toolUseId) && surfaceIds.has(receipt.surfaceId));
  return placed ? 'complete' : 'incomplete';
}
