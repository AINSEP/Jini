import { dirname, resolve } from 'node:path';
import { BATCH_ID_PATTERN } from './attachment-types.js';

/** The sidecar fields this module reads, as `attachment-persistence.ts`'s `PersistedAttachmentRecord` writes
 *  them. `claimedRunId` and `batchDirectory` are deliberately not persisted by that writer — the
 *  latter is re-derived here for exactly the reason its doc gives. */
export interface SidecarRecord {
  readonly id: string;
  readonly filePath: string;
  readonly size: number;
  readonly batchId: string;
  readonly dev: number;
  readonly ino: number;
  readonly mtimeMs?: number;
  readonly ctimeMs?: number;
  readonly ownerId?: string;
}

/** Field types a sidecar must carry, checked as data so the validator stays one flat loop —
 *  shared by owner preview and restart adoption. `name`/`kind`/`createdAt` are validated
 *  even though this module does not read them: a record missing them is not one that writer
 *  produced, and accepting it would mean trusting a differently-shaped file. */
const SIDECAR_FIELD_TYPES: Readonly<Record<string, string>> = {
  id: "string",
  filePath: "string",
  name: "string",
  kind: "string",
  size: "number",
  batchId: "string",
  dev: "number",
  ino: "number",
  createdAt: "number",
};

/** Validates required field types and optional legacy timestamps. Pure, O(1) time/space. */
function hasSidecarFieldTypes({ candidate }: { candidate: Record<string, unknown> }, _options = {}): boolean {
  return Object.entries(SIDECAR_FIELD_TYPES).every(([field, type]) => typeof candidate[field] === type)
    && ["mtimeMs", "ctimeMs"].every(field => candidate[field] === undefined || typeof candidate[field] === "number");
}

/** `true` when `raw` has the writer's required fields and optional legacy timestamps.
 * Pure, O(1) time/space; malformed fields return `false`.
 */
export function isChatAttachmentSidecarShape(required: { raw: unknown }, _optional: Record<string, never> = {}): required is { raw: SidecarRecord & Record<string, unknown> } {
  const { raw } = required;
  if (typeof raw !== "object" || raw === null) return false;
  const candidate = raw as Record<string, unknown>;
  if (!hasSidecarFieldTypes({ candidate })) return false;
  return candidate.ownerId === undefined || typeof candidate.ownerId === "string";
}

/**
 * The record's real file path, or `undefined` when the sidecar does not name a file directly inside
 * its own batch directory under `canonicalUploadDirectory`. Owner preview and restart adoption use this same gate.
 *
 * Pure and exported so hostile records can be exercised directly, without staging files on disk.
 */
export function resolveContainedAttachmentPath(
  { record, canonicalUploadDirectory }: { record: SidecarRecord; canonicalUploadDirectory: string },
  _optional: Record<string, never> = {}
): string | undefined {
  if (!BATCH_ID_PATTERN.test(record.batchId)) return undefined;
  const batchDirectory = resolve(canonicalUploadDirectory, record.batchId);
  const filePath = resolve(record.filePath);
  return dirname(filePath) === batchDirectory ? filePath : undefined;
}

