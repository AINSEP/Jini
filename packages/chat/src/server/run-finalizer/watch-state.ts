import { RUN_TIMING_EVENT } from '../../core/run-timing.js';
import type { RunIdPolicy } from "../../core/durable-runs/ports.js";
import { isTerminalRunStatus, type ChatMessage } from "../../core/messages.js";
import { checkpointProgress } from "../../core/checkpoint-interval.js";

import type { ChatRunLedger } from "../../core/durable-runs/ledger-contracts.js";
import { runContentFromEvents } from "../../core/run-events/entry.js";
import type { RunFrameCarry } from "@jini-ai/core/contracts/site/core-run-events";

import type { RunDaemonClient } from "./ports.js";
import type { collectRunTiming } from "./run-timing.js";
import { approximateJsonBytes, type CheckpointWatch } from "../../core/durable-runs/run-finalizer.js";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

/**
 * @file The record the run finalizer keeps for one watched run, how one is made, and the rules
 * about it that need no engine state: which message may be watched, which of its event lists is
 * the complete one, and how a watch is stopped.
 */

type CheckpointState = NonNullable<Parameters<ChatRunLedger["checkpoint"]>[1]>["previous"];

/** One run being watched: the events received on the current connection, and whether it failed. */
export interface Watch extends CheckpointWatch {
  /** Last exact persisted projection. Owned by this watch; no ledger cache/release lifecycle. */
  checkpointState?: CheckpointState;
  readonly daemon: RunDaemonClient;
  readonly abortStream: AbortController;
  resolutionDeadline: number;
  readonly principalId: string;
  readonly conversationId: string;
  readonly messageId: string;
  readonly queuedAt: number | undefined;
  timing?: AgentEvent;
  readonly attemptBase: AgentEvent[];
  events: AgentEvent[];
  /** Keep the last complete checkpoint while a reconnect is still replaying an earlier prefix. */
  retainedEvents: AgentEvent[];
  /** The daemon's position of the last applied frame; a reconnect asks for what follows it.
   * Set only when the finalizer resumes from cursors. */
  replayCursor?: string | undefined;
  /** The timing collector of the current replay; a resumed connection keeps feeding it. */
  timingCollector?: ReturnType<typeof collectRunTiming> | undefined;
  /** Split-echo-line memory for the current connection; reset with `events` on every replay.
   * A cursor-based resume continues that replay and keeps the existing carry. */
  frameCarry: RunFrameCarry;
  failed: boolean;
}

/** Close progress scheduling before aborting I/O or awaiting storage. A late checkpoint completion
 * must not resurrect a watch that settled, was canceled, or failed to persist.
 * @complexity O(1) time and space; idempotent timer cancellation and stream abort. */
export function stopWatch({ watch }: { watch: Watch }, _options = {}): void {
  watch.terminal = true;
  watch.trailing?.();
  watch.trailing = undefined;
  watch.abortStream.abort();
}

export function watchable({ message, isDaemonRunId }: { message: ChatMessage; isDaemonRunId: RunIdPolicy }, _optional = {}): boolean {
  // Only host-owned assistant attempts can be replayed and settled through this daemon.
  if (message.role !== "assistant" || !message.runId || !isDaemonRunId({ runId: message.runId })) return false;
  return message.runStatus !== undefined && !isTerminalRunStatus({ status: message.runStatus });
}

export function makeWatch({ principalId, conversationId, message, runId, daemon, attemptBase, now, resolutionTimeoutMs }: {
  principalId: string; conversationId: string; message: ChatMessage; runId: string; daemon: RunDaemonClient; attemptBase: AgentEvent[]; now: number; resolutionTimeoutMs: number;
}, { queuedAt }: { queuedAt?: number | undefined } = {}): Watch {
  const progress = checkpointProgress({ events: message.events ?? [] });
  return {
    daemon,
    abortStream: new AbortController(),
    resolutionDeadline: now + resolutionTimeoutMs,
    principalId,
    conversationId,
    messageId: message.id,
    runId,
    queuedAt: queuedAt ?? (attemptBase.length === 0 ? message.startedAt : undefined),
    attemptBase,
    events: [...(message.events ?? [])],
    retainedEvents: [...(message.events ?? [])],
    failed: false,
    frameCarry: {},
    checkpointedAt: Number.NEGATIVE_INFINITY,
    checkpointedBytes: approximateJsonBytes({ value: message.events ?? [] }),
    checkpointedTextCharacters: progress.textCharacters,
    checkpointedExtensionEvents: progress.extensionEvents,
    checkpointedTools: progress.tools,
    checkpointPending: false,
    terminal: false,
  };
}

export function interruptionEvents({ watch }: { watch: Watch }, _optional = {}): AgentEvent[] {
  // Storage coalesces text deltas. Equal event counts can still mean a shorter replay prefix,
  // so both text length and event count must catch up before replacing the retained checkpoint.
  const timing = watch.events.findLast(event => event.kind === 'ext' && event.name === RUN_TIMING_EVENT);
  const count = watch.events.length - (timing === undefined ? 0 : 1);
  const complete = count >= watch.retainedEvents.length &&
    runContentFromEvents({ events: watch.events }).length >= runContentFromEvents({ events: watch.retainedEvents }).length;
  const events = complete ? watch.events
    : timing === undefined ? watch.retainedEvents : [...watch.retainedEvents, timing];
  return watch.timing ? [...events, watch.timing] : events;
}
