/** @module agent-protocol/acp/session-suppression
 * Diagnostics for text an ACP session hid from the visible stream: the
 * per-chunk `acp_*_text_suppression` events and the end-of-turn summaries.
 * Split out of `session-run.ts`, which keeps the run lifecycle. It imports
 * only the `AcpRun` type from there, so there is no runtime import cycle.
 */
import { ACP_RAW_EVENT_SHAPE_DIAGNOSTIC_LIMIT } from './constants.js';
import type { AcpRun } from './session-run.js';

/** `source` tag on every diagnostic this session reports about the ACP JSON-RPC stream. */
export const ACP_JSON_RPC_SOURCE = 'acp-json-rpc';

export interface SuppressionSummary {
  suppressedChars: number;
  suppressedChunks: number;
  openedBlocks: number;
  closedBlocks: number;
}

type SuppressionStats = SuppressionSummary & { pendingCandidateChars: number; suppressing: boolean };

export function emptySuppressionSummary(): SuppressionSummary {
  return { suppressedChars: 0, suppressedChunks: 0, openedBlocks: 0, closedBlocks: 0 };
}

// Same as session-run's sendAgent; repeated here so this module needs no runtime import from it.
function sendAgent(run: AcpRun, { payload }: { payload: unknown }): void {
  run.options.send({ event: 'agent', payload });
}

function applySuppressionStats({ summary, stats, delta }: {
  summary: SuppressionSummary;
  stats: SuppressionStats;
  delta: number;
}): void {
  summary.suppressedChars += delta;
  summary.suppressedChunks = stats.suppressedChunks;
  summary.openedBlocks = stats.openedBlocks;
  summary.closedBlocks = stats.closedBlocks;
}

function sendSuppressionDiagnostic(run: AcpRun, diagnostic: {
  name: string;
  reason: string;
  summary: SuppressionSummary;
  stats: SuppressionStats;
}): void {
  if (run.artifactSuppressionDiagnosticCount >= ACP_RAW_EVENT_SHAPE_DIAGNOSTIC_LIMIT) return;
  run.artifactSuppressionDiagnosticCount += 1;
  const { summary, stats } = diagnostic;
  sendAgent(run, {
    payload: {
    type: 'diagnostic',
    name: diagnostic.name,
    source: ACP_JSON_RPC_SOURCE,
    elapsedMs: Date.now() - run.runStartedAt,
    reason: diagnostic.reason,
    suppressedChars: summary.suppressedChars,
    suppressedChunks: summary.suppressedChunks,
    openedBlocks: summary.openedBlocks,
    closedBlocks: summary.closedBlocks,
    pendingCandidateChars: stats.pendingCandidateChars,
    suppressing: stats.suppressing,
  },
  });
}

export function noteArtifactTextSuppression(run: AcpRun, { reason }: { reason: string }): void {
  const { state } = run;
  if (!state.dsmlArtifactSuppressor) return;
  const stats = state.dsmlArtifactSuppressor.stats();
  const suppressedDelta = stats.suppressedChars - state.dsmlArtifactSuppressorLastSuppressedChars;
  if (suppressedDelta <= 0) return;
  state.dsmlArtifactSuppressorLastSuppressedChars = stats.suppressedChars;
  applySuppressionStats({ summary: run.artifactTextSuppressionSummary, stats, delta: suppressedDelta });
  sendSuppressionDiagnostic(run, {
    name: 'acp_artifact_text_suppression', reason, summary: run.artifactTextSuppressionSummary, stats,
  });
}

export function emitArtifactTextSuppressionSummary(run: AcpRun): void {
  const summary = run.artifactTextSuppressionSummary;
  if (summary.suppressedChars <= 0) return;
  if (run.resolved.executionProfile === 'filesystem') {
    sendAgent(run, {
      payload: {
      type: 'diagnostic',
      name: 'unexpected_text_artifact_in_filesystem_run',
      source: ACP_JSON_RPC_SOURCE,
      elapsedMs: Date.now() - run.runStartedAt,
      suppressedChars: summary.suppressedChars,
      suppressedChunks: summary.suppressedChunks,
      openedBlocks: summary.openedBlocks,
      closedBlocks: summary.closedBlocks,
    },
    });
  }
  sendAgent(run, {
    payload: {
    type: 'diagnostic',
    name: 'acp_artifact_text_suppression_summary',
    source: ACP_JSON_RPC_SOURCE,
    elapsedMs: Date.now() - run.runStartedAt,
    ...summary,
  },
  });
}

export function noteToolCallTextSuppression(run: AcpRun, { reason }: { reason: string }): void {
  const stats = run.toolCallTextSuppressor.stats();
  const suppressedDelta = stats.suppressedChars - run.toolCallTextSuppressorLastSuppressedChars;
  if (suppressedDelta <= 0) return;
  run.toolCallTextSuppressorLastSuppressedChars = stats.suppressedChars;
  applySuppressionStats({ summary: run.toolCallTextSuppressionSummary, stats, delta: suppressedDelta });
  sendSuppressionDiagnostic(run, {
    name: 'acp_tool_call_text_suppression', reason, summary: run.toolCallTextSuppressionSummary, stats,
  });
}

export function emitToolCallTextSuppressionSummary(run: AcpRun): void {
  if (run.toolCallTextSuppressionSummary.suppressedChars <= 0) return;
  sendAgent(run, {
    payload: {
    type: 'diagnostic',
    name: 'acp_tool_call_text_suppression_summary',
    source: ACP_JSON_RPC_SOURCE,
    elapsedMs: Date.now() - run.runStartedAt,
    ...run.toolCallTextSuppressionSummary,
  },
  });
}
