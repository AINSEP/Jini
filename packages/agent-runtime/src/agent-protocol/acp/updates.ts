/** ACP status and artifact-write classification. */
import type { UnknownRecord } from './types.js';
import { asObject } from './json.js';

/**
 * Normalises the `status` field of an ACP update to a lowercase,
 * whitespace-and-punctuation-stripped token. Returns `''` when the field
 * is absent or not a string, so all status comparisons use the token form.
 *
 * @param update - A parsed ACP `session/update` params object.
 */
export function acpUpdateStatus({ update }: { update: UnknownRecord }, _optional: Record<string, never> = {}): string {
  return typeof update.status === 'string'
    ? update.status.trim().toLowerCase().replace(/[\s_-]+/g, '')
    : '';
}
/**
 * Returns `true` when the update's `status` field represents a successful
 * terminal state (`completed`, `complete`, `succeeded`, or `success`).
 * Used to decide when to emit deferred artifact-write tool events.
 */
export function isAcpCompletedStatus({ update }: { update: UnknownRecord }, _optional: Record<string, never> = {}): boolean {
  const status = acpUpdateStatus({ update });
  return status === 'completed' || status === 'complete' || status === 'succeeded' || status === 'success';
}
const ACP_TERMINAL_FAILURE_STATUSES: ReadonlySet<string> = new Set(['failed', 'failure', 'error', 'cancelled', 'canceled']);
/**
 * Returns `true` when the update's `status` field represents a terminal
 * failure state (`failed`, `failure`, `error`, `cancelled`, or `canceled`).
 * Used to clean up pending write-suppression state and emit failed tool events.
 */
export function isAcpTerminalFailureStatus({ update }: { update: UnknownRecord }, _optional: Record<string, never> = {}): boolean {
  const status = acpUpdateStatus({ update });
  return ACP_TERMINAL_FAILURE_STATUSES.has(status);
}
/**
 * Extracts and trims the `toolCallId` string from an ACP update, or returns
 * `null` when absent or empty. Used as a stable dedup key for artifact-write
 * tracking across update frames.
 *
 * @param update - A parsed ACP `session/update` params object.
 */
export function acpToolCallId({ update }: { update: UnknownRecord }, _optional: Record<string, never> = {}): string | null {
  return typeof update.toolCallId === 'string' && update.toolCallId.trim()
    ? update.toolCallId.trim()
    : null;
}
/**
 * Returns `true` when the update's `title` or `name` field contains a word
 * that indicates a file-write operation (`edit`, `write`, `create`, `update`,
 * `save`, `patch`, or `replace`). Used to heuristically identify
 * artifact-write tool calls before their `toolCallId` is known.
 *
 * @param update - A parsed ACP `session/update` params object.
 */
export function isAcpArtifactWriteLabel({ update }: { update: UnknownRecord }, _optional: Record<string, never> = {}): boolean {
  const label = [
    typeof update.title === 'string' ? update.title : '',
    typeof update.name === 'string' ? update.name : '',
  ].join(' ');
  return /\b(?:edit|write|create|update|save|patch|replace)\b/i.test(label);
}
/**
 * Returns `true` when an ACP update represents the terminal completion of an
 * artifact-write tool call and should arm the DSML text suppressor. Requires
 * a completed status combined with either a write-style label or a tool call
 * id tracked in `writeToolCallIds`.
 *
 * @param update - A parsed ACP `session/update` params object.
 * @param writeToolCallIds - The set of tool call ids identified as artifact writes so far.
 */
export function isAcpArtifactWriteUpdate({ update, writeToolCallIds }: { update: UnknownRecord; writeToolCallIds: Set<string> }, _optional: Record<string, never> = {}): boolean {
  if (!isAcpCompletedStatus({ update })) return false;
  const toolCallId = acpToolCallId({ update });
  return isAcpArtifactWriteLabel({ update }) || (toolCallId ? writeToolCallIds.has(toolCallId) : false);
}
// Best-effort file path for an ACP artifact-write tool call. ACP can carry a
// `locations: [{ path }]` array and/or `content: [{ type:'diff', path }]`
// entries, but many agents omit both and send only a human `title` ("edit").
// Returns null when no concrete path is present; the caller then falls back to
// the toolCallId as a dedup key.
/**
 * Best-effort extraction of a concrete file path from an ACP artifact-write
 * tool call update, checking three sources in priority order:
 * 1. `locations` or `content` array entries with a `path` field.
 * 2. `rawInput.path`, `rawInput.file_path`, or `rawInput.filename`.
 * 3. A filename token embedded in the human-readable `title` field.
 *
 * Returns `null` when no concrete path is present; the caller then falls
 * back to the toolCallId as a dedup key.
 *
 * @param update - A parsed ACP `session/update` params object.
 * @returns An absolute or relative file path string, or `null` when absent.
 */
export function acpArtifactWritePath({ update }: { update: UnknownRecord }, _optional: Record<string, never> = {}): string | null {
  return entryArrayPath(update) ?? rawInputPath(update) ?? titlePath(update);
}
/** Returns the trimmed string when `value` is a non-blank string, else `null`. */
function trimmedNonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
/** Source 1 of `acpArtifactWritePath`. */
function entryArrayPath(update: UnknownRecord): string | null {
  // 1. ACP `locations: [{ path }]` and `content: [{ path }]` (diff entries).
  for (const field of [update.locations, update.content]) {
    if (!Array.isArray(field)) continue;
    for (const entry of field) {
      const path = trimmedNonEmpty(asObject({ value: entry })?.path);
      if (path) return path;
    }
  }
  return null;
}
/** Source 2 of `acpArtifactWritePath`. */
function rawInputPath(update: UnknownRecord): string | null {
  // 2. Tool input echoed by some agents as `rawInput.{path,file_path,filename}`.
  const rawInput = asObject({ value: update.rawInput });
  for (const key of ['path', 'file_path', 'filename']) {
    const value = trimmedNonEmpty(rawInput?.[key]);
    if (value) return value;
  }
  return null;
}
/** Source 3 of `acpArtifactWritePath`. */
function titlePath(update: UnknownRecord): string | null {
  // 3. A filename token embedded in the human title, e.g. "Write index.html".
  // Keeping the real extension lets `isArtifactPath` correctly EXCLUDE
  // non-artifact writes (e.g. "edit config.json"), matching the claude path.
  const title = typeof update.title === 'string' ? update.title : '';
  const match = title.match(/(?<![\w./-])[\w./-]+\.[A-Za-z0-9]+/);
  if (match?.[0]) return match[0];
  return null;
}
