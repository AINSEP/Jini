import { dedupeToolUsesById } from "../../core/tool-events.js";
import { persistedEvents } from "../../core/persisted-events.js";
import type { CheckpointState, RunProgress } from "../../core/durable-runs/ledger-contracts.js";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

/** Compare unchanged prefix values; compacting text creates fresh objects, while large tool
 * payloads normally retain their reference. Never parse the saved SQL column here. */
function sameEvent(left: AgentEvent, right: AgentEvent | undefined): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

/** Preserve tool barriers absent from a replay, with one persisted use per tool ID. Only the
 * saved TOOL events matter here, so a caller may pass just those (the full checkpoint never
 * loads the saved prefix; it reads the tool entries the replay lacks).
 * @complexity O(n) time and space in the combined saved and incoming event count. */
export function keepToolCheckpoints(saved: readonly AgentEvent[], incoming: readonly AgentEvent[]): AgentEvent[] {
  const seen = new Set(incoming.map(event => toolKey({ event })));
  // Deduplicate after merging: a legacy checkpoint or replay can repeat an ID with different
  // serialized input. The shared ID rule owns identity; JSON equality does not.
  return dedupeToolUsesById({ events: [...incoming, ...saved.filter((event) => { const id = toolKey({ event }); return id !== "" && !seen.has(id); })] });
}

/**
 * The events a checkpoint stores: the replay, then the saved tool barriers it lacks, in persisted
 * form. The receipt delta and the full checkpoint both store exactly this, so the two paths agree.
 * @complexity O(n) time and space in the combined saved and incoming event count.
 */
export function mergedCheckpointEvents({ saved, incoming }: { saved: readonly AgentEvent[]; incoming: readonly AgentEvent[] }, _options = {}): readonly AgentEvent[] {
  // Saved legacy rows can still hold oversized tool inputs; the merge stores their persisted form.
  return persistedEvents(keepToolCheckpoints(saved, incoming));
}

/**
 * The receipt delta: the merge computed from `previous.events`, which the caller's CAS guards
 * prove equal to the stored array, then spliced after the longest common prefix. Appends, a
 * growing last text, thinking replacement, tool identity deduplication and saved-only barriers
 * all stay on this path; only a shorter content falls back (the full path rejects it).
 * @returns The splice, whether it is progress, and the stored events the next receipt holds.
 * @complexity O(prefix events + changed tail bytes) time; O(changed tail bytes) temporary space.
 */
export function checkpointDelta(
  { previous, progress }: { previous: CheckpointState; progress: RunProgress }, _options = {},
): { removeCharacters: number; suffix: string; grown: boolean; events: readonly AgentEvent[] } | undefined {
  if (progress.content.length < previous.content.length) return undefined;
  const saved = previous.events;
  const events = mergedCheckpointEvents({ saved, incoming: progress.events });
  return { ...spliceAfterCommonPrefix({ saved, events }), events,
    grown: progress.content.length > previous.content.length || hasNewToolProgress({ saved, incoming: events }) };
}

/**
 * The SQL splice that turns `JSON.stringify(saved)` into `JSON.stringify(events)`. SQL counts
 * characters in the removed tail, so non-BMP text never uses JS UTF-16 offsets. The comma before
 * the first changed element stays in place unless one side ends at the common prefix.
 * @complexity O(common prefix events) comparisons plus O(changed bytes) serialization.
 */
function spliceAfterCommonPrefix({ saved, events }: { saved: readonly AgentEvent[]; events: readonly AgentEvent[] }, _options = {}): { removeCharacters: number; suffix: string } {
  const shorter = Math.min(saved.length, events.length);
  let common = 0;
  while (common < shorter && sameEvent(saved[common]!, events[common])) common++;
  const removedSeparator = common > 0 && common < saved.length && common === events.length ? ',' : '';
  const addedSeparator = common > 0 && common < events.length && common === saved.length ? ',' : '';
  const removed = removedSeparator + JSON.stringify(saved.slice(common)).slice(1);
  return { removeCharacters: codePoints(removed), suffix: addedSeparator + JSON.stringify(events.slice(common)).slice(1) };
}

/** SQL `length()` of a string: Unicode code points, counted without allocating an array of them. */
export function codePoints(text: string): number {
  let count = 0;
  for (const _character of text) count++;
  return count;
}

/** Same tool identity rule as the full checkpoint's progress check. O(saved + incoming events). */
export function hasNewToolProgress({ saved, incoming }: { saved: readonly AgentEvent[]; incoming: readonly AgentEvent[] }, _options = {}): boolean {
  return hasNewToolKey({ savedKeys: new Set(saved.map(event => toolKey({ event }))), incoming });
}

/** {@link hasNewToolProgress} when only the saved tool keys were read, not the saved events. */
export function hasNewToolKey({ savedKeys, incoming }: { savedKeys: ReadonlySet<string>; incoming: readonly AgentEvent[] }, _options = {}): boolean {
  return incoming.some(event => { const key = toolKey({ event }); return key !== '' && !savedKeys.has(key); });
}

/** Durable tool identity shared by the full merge and delta progress check. */
export function toolKey({ event }: { event: AgentEvent }, _options = {}): string {
  if (event.kind === 'tool_use') return 'use:' + event.id;
  if (event.kind === 'tool_result') return 'result:' + event.toolUseId;
  return '';
}

/** Build a receipt for the events the checkpoint stored; callers own its watch lifetime.
 * SQL supplies content/event lengths; the removed tail counts Unicode code points. Retain only
 * a bounded suffix for CAS, so a multi-MB tool result never becomes a guard parameter twice.
 * @complexity O(last event bytes) serialization/counting; O(last event bytes) transient space,
 * with at most 256 UTF-16 units retained beyond the existing projection references.
 */
export function checkpointState(
  { progress, length, contentLength, version }: { progress: RunProgress; length: number; contentLength: number; version: string }, _options = {},
): CheckpointState {
  const last = progress.events.at(-1);
  const fullTail = last === undefined ? '[]' : JSON.stringify(last) + ']';
  // Count SQL characters without allocating an array of code points for a multi-MB tool result.
  const tailLength = codePoints(fullTail);
  let tail = fullTail.slice(-256);
  if (/^[\uDC00-\uDFFF]/u.test(tail)) tail = tail.slice(1);
  return { content: progress.content, events: progress.events, version, length, contentLength, tailLength, tail };
}
