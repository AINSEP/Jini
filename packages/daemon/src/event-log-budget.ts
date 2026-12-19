/**
 * The in-memory event log's opt-in byte budget: how much payload one ended run, and the whole log, may
 * hold, and what gives way first when either is over.
 *
 * **Off by default, and only for ended runs.** Replay returns slimmed entries as they now are, with
 * nothing in the replay result saying that an entry was slimmed, only the marker text inside it. A host
 * that builds its saved transcript from a replay with no cursor (a run finalizer that reconnects and
 * re-reads from the start, or a first browser subscribe) would save those markers and cut text over the
 * real data. So:
 * - the budget is off unless the host sets `maxBytesPerRun` / `maxTotalBytes`;
 * - even when it is on, a live run is never slimmed, so every mid-run reconnect gets exactly what was
 *   streamed; a run is slimmed only once its `'end'` is appended;
 * - a host whose finalizer can replay an ended run from no cursor must not enable it until replay
 *   marks slimmed entries (a flag or cursor the finalizer can use to keep its own earlier copy).
 *
 * When an ended run is over budget, old entries are slimmed in place rather than dropped, in this
 * order, oldest entry first:
 *
 * 1. **Media.** A `tool_result`'s inline `media` (screenshots) is removed and its `content` gains a line
 *    that says how many images and bytes were removed and why. Images are most of the bytes and the least
 *    of the meaning a replay needs. A reference to an image the lifecycle saved to the host's store is
 *    kept: it is a few bytes, and it is the only way back to that picture.
 * 2. **Long diagnostic and tool text.** Over {@link SLIM_TEXT_MAX_CHARS}, a `tool_result`'s `content`,
 *    a `tool_use`'s long input strings, a `raw` line and a `stdout`/`stderr` chunk are cut, ending in
 *    a marker naming the kept and original size.
 *
 * Never slimmed: assistant text, thinking, status, usage, errors, and every entry's id, kind and tool
 * ids, so a replay still has the whole conversation and every tool card, in order. If a run is still
 * over budget after both passes, it is all such text, and it is kept: the budget is a target for the
 * bulky parts, not a reason to lose the conversation.
 *
 * Slimming replaces an entry object with a new one; it never mutates an entry a caller already holds.
 */
import type { EventLogEntry } from '@jini-ai/protocol';
import { sliceWholeChars } from './tool-result-diagnostics.js';

/**
 * A sane desktop value for `maxBytesPerRun` when a host opts in (the default is off). After the stdout
 * framing fixes, a run of 82 Playwright screenshots holds about 22 MB, and an ordinary chat run under
 * 1 MB, so 32 MiB keeps every image of nearly every run, while one runaway run (hundreds of full-page
 * screenshots) cannot hold hundreds of MB after it ends.
 */
export const SUGGESTED_MAX_EVENT_LOG_BYTES_PER_RUN = 32 * 1024 * 1024;

/**
 * A sane desktop value for `maxTotalBytes` when a host opts in (the default is off). A desktop daemon
 * runs a handful of chats at once; 128 MiB is four runs at their full budget. Only ended runs are
 * slimmed to meet it.
 */
export const SUGGESTED_MAX_EVENT_LOG_BYTES = 128 * 1024 * 1024;

/** Characters of a long diagnostic or tool text field kept when it is slimmed. */
export const SLIM_TEXT_MAX_CHARS = 16 * 1024;

/** Longest string a slimmed `tool_use` input keeps, so its shape (`toolId`, `path`, `url`) survives. */
const SLIM_INPUT_STRING_MAX_CHARS = 1024;

/**
 * Approximate payload size: string characters, key characters, and 8 per other leaf. It walks the
 * value once without serializing it, and is what the budget counts; for the base64 and text that make
 * up nearly all of a large payload it equals the serialized size to within quoting.
 * @complexity O(n) in the payload's characters and nodes.
 */
export function estimatePayloadBytes(value: unknown, depth = 0): number {
  if (typeof value === 'string') return value.length;
  if (value === null || typeof value !== 'object' || depth > 64) return 8;
  let total = 2;
  if (Array.isArray(value)) {
    for (const item of value) total += estimatePayloadBytes(item, depth + 1) + 1;
    return total;
  }
  for (const [key, item] of Object.entries(value)) total += key.length + 3 + estimatePayloadBytes(item, depth + 1);
  return total;
}

type Payload = Record<string, unknown>;

function asPayload(data: unknown): Payload | undefined {
  return typeof data === 'object' && data !== null && !Array.isArray(data) ? data as Payload : undefined;
}

function cutText(text: string, why: string): string {
  if (text.length <= SLIM_TEXT_MAX_CHARS) return text;
  const kept = sliceWholeChars(text, SLIM_TEXT_MAX_CHARS);
  return `${kept}\n[jini: ${why}; kept ${kept.length} of ${text.length} characters]`;
}

function cutInputStrings(value: unknown): unknown {
  if (typeof value === 'string') {
    if (value.length <= SLIM_INPUT_STRING_MAX_CHARS) return value;
    const kept = sliceWholeChars(value, SLIM_INPUT_STRING_MAX_CHARS);
    return `${kept}… [jini: cut in this ended run's log to stay within its byte budget; kept ${kept.length} of ${value.length} characters]`;
  }
  if (Array.isArray(value)) return value.map(cutInputStrings);
  const record = asPayload(value);
  return record ? Object.fromEntries(Object.entries(record).map(([key, item]) => [key, cutInputStrings(item)])) : value;
}

/** An image saved to the host's store: a few bytes of URL, so removing it would save nothing and lose the picture. */
function isStoredImageReference(block: unknown): boolean {
  const record = asPayload(block);
  return record?.type === 'image' && typeof record.url === 'string' && record.data === undefined;
}

/** A tool result's media split into inline images (removable) and stored references (kept), or `undefined` when it has no inline image. */
function splitResultMedia(entry: EventLogEntry): { readonly data: Payload; readonly inline: readonly unknown[]; readonly kept: readonly unknown[] } | undefined {
  const data = asPayload(entry.data);
  if (entry.event !== 'agent' || data?.type !== 'tool_result' || !Array.isArray(data.media)) return undefined;
  const inline = data.media.filter((block) => !isStoredImageReference(block));
  if (inline.length === 0) return undefined;
  return { data, inline, kept: data.media.filter(isStoredImageReference) };
}

/** Tier 1: the entry without its inline media, or `undefined` when it carries none. Stored-image references stay. */
export function slimEntryMedia(entry: EventLogEntry, { budgetBytes }: { budgetBytes: number }): EventLogEntry | undefined {
  const split = splitResultMedia(entry);
  if (split === undefined) return undefined;
  const { media: _all, ...rest } = split.data;
  const media = split.inline;
  const bytes = estimatePayloadBytes(media);
  const content = typeof rest.content === 'string' ? rest.content : '';
  const note = `[jini: ${media.length} ${media.length === 1 ? 'image' : 'images'} (${bytes} bytes) removed from this ended run's log to keep it within its ${budgetBytes}-byte budget. A copy the host saved while the run streamed still has them.]`;
  return { ...entry, data: { ...rest, content: content ? `${content}\n${note}` : note, ...(split.kept.length > 0 ? { media: split.kept } : {}) } };
}

const SLIM_TEXT_WHY = "cut in this ended run's log to stay within its byte budget";

/** The entry with its string `field` cut, or `undefined` when that field is not a long string. */
function cutLongField(entry: EventLogEntry, data: Record<string, unknown>, field: 'chunk' | 'content' | 'line'): EventLogEntry | undefined {
  const value = data[field];
  if (typeof value !== 'string' || value.length <= SLIM_TEXT_MAX_CHARS) return undefined;
  return { ...entry, data: { ...data, [field]: cutText(value, SLIM_TEXT_WHY) } };
}

/** Tier 2 for an `agent` entry: a tool result's or raw line's long text, or a tool input's long strings. */
function slimAgentText(entry: EventLogEntry, data: Record<string, unknown>): EventLogEntry | undefined {
  if (data.type === 'tool_result') return cutLongField(entry, data, 'content');
  if (data.type === 'raw') return cutLongField(entry, data, 'line');
  if (data.type !== 'tool_use' || estimatePayloadBytes(data.input) <= SLIM_TEXT_MAX_CHARS) return undefined;
  return { ...entry, data: { ...data, input: cutInputStrings(data.input) } };
}

/** Tier 2: the entry with its long diagnostic or tool text cut, or `undefined` when nothing is long. */
export function slimEntryText(entry: EventLogEntry): EventLogEntry | undefined {
  const data = asPayload(entry.data);
  if (!data) return undefined;
  if (entry.event === 'stdout' || entry.event === 'stderr') return cutLongField(entry, data, 'chunk');
  return entry.event === 'agent' ? slimAgentText(entry, data) : undefined;
}
