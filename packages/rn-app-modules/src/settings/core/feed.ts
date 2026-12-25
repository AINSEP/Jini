/**
 * @file The scoped settings change feed: bounded pages of visible namespaces and a
 * partition-bound cursor.
 *
 * It reuses the canonical ledger's revision stream and the canonical disclosure rule
 * (`isRevisionVisibleTo`); it never carries a setting VALUE, only namespaces to re-read through
 * the ordinary authorized read path.
 */
import type { UUID } from '@jini-ai/core/primitives';
import type { SettingsRepoPort } from '@jini-ai/core/settings';
import { isRevisionVisibleTo } from '@jini-ai/core/settings';
import { SettingsCursorError, SettingsInputError } from './errors.js';

/** Default feed page size when the caller names none. */
export const SETTINGS_FEED_DEFAULT_LIMIT = 50;

/** Hard feed page ceiling; a larger request is clamped, never refused. */
export const SETTINGS_FEED_MAX_LIMIT = 200;

/**
 * Parses a caller limit: absent is the default, oversized is clamped, malformed is refused.
 *
 * @throws {SettingsInputError} for a non-integer or non-positive limit.
 * @complexity O(1).
 */
export function boundedFeedLimit(required: { limit: number | undefined }): number {
  if (required.limit === undefined) return SETTINGS_FEED_DEFAULT_LIMIT;
  if (!Number.isSafeInteger(required.limit) || required.limit < 1) throw new SettingsInputError({ message: 'limit must be a positive integer' });
  return Math.min(required.limit, SETTINGS_FEED_MAX_LIMIT);
}

/**
 * The opaque cursor: its partition and the last examined seq, as JSON.
 *
 * @complexity O(1).
 */
export function encodeFeedCursor(required: { partitionKey: string; seq: number }): string {
  return JSON.stringify([required.partitionKey, required.seq]);
}

/**
 * Reads a cursor this partition produced. A cursor from another partition is refused rather than
 * silently restarting the feed (which would repeat every change forever).
 *
 * @throws {SettingsCursorError} for a malformed cursor or one from another partition.
 * @complexity O(cursor length).
 */
export function decodeFeedCursor(required: { cursor: string; partitionKey: string }): number {
  let parsed: unknown;
  try {
    parsed = JSON.parse(required.cursor);
  } catch {
    parsed = undefined;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string'
    || typeof parsed[1] !== 'number' || !Number.isSafeInteger(parsed[1]) || parsed[1] < 0) {
    throw new SettingsCursorError({ message: 'invalid cursor: pass the cursor from the previous feed page unchanged' });
  }
  if (parsed[0] !== required.partitionKey) {
    throw new SettingsCursorError({ message: 'invalid cursor: it belongs to another settings partition' });
  }
  return parsed[1];
}

/** One bounded read of the ledger, filtered for the viewer and the bound namespace. */
export interface SettingsFeedReadRequest {
  readonly repo: SettingsRepoPort;
  readonly workspaceId: UUID;
  readonly viewerPrincipalId: UUID;
  readonly namespace: string;
  readonly sinceSeq: number;
  readonly limit: number;
}

/**
 * Reads one page and reports the namespaces the viewer may re-read.
 *
 * The cursor advances over every examined revision, visible or not, so a stream of changes the
 * viewer cannot see does not make it re-examine them forever.
 *
 * @complexity O(page size) repo reads.
 */
export async function readSettingsFeed(required: SettingsFeedReadRequest): Promise<{ namespaces: string[]; nextSeq: number; hasMore: boolean }> {
  const limit = boundedFeedLimit({ limit: required.limit });
  const candidates = await required.repo.listRevisionsSince({
    sinceSeq: required.sinceSeq, limit: limit + 1, workspaceId: required.workspaceId,
  });
  const revisions = candidates.slice(0, limit);
  const namespaces = new Set<string>();
  const viewer = { workspaceId: required.workspaceId, principalId: required.viewerPrincipalId };
  for (const revision of revisions) {
    if (!isRevisionVisibleTo({ revision, viewer })) continue;
    const definition = await required.repo.findDefinitionBySettingId({ settingId: revision.settingId });
    if (definition?.namespace === required.namespace) namespaces.add(definition.namespace);
  }
  const last = revisions[revisions.length - 1];
  return {
    namespaces: [...namespaces],
    nextSeq: last === undefined ? required.sinceSeq : last.seq,
    hasMore: candidates.length > limit,
  };
}
