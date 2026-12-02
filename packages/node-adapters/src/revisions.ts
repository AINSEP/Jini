import { createHash, randomUUID } from 'node:crypto';

/** Structural ports shared by memory and SQL revision repositories; no domain implementation edge. */
export interface RevisionRuntime {
  nowIso(): string;
  newId(): string;
  hashJsonText(text: string): string;
}

/**
 * Binds native IDs and exact UTF-8 SHA-256 revision digests. The host owns the clock so scheduled
 * reads and revision writes use the same time policy; this adapter never resolves host settings.
 */
export function createNodeRevisionRuntime(
  required: Pick<RevisionRuntime, 'nowIso'>,
  optional: Partial<Pick<RevisionRuntime, 'newId' | 'hashJsonText'>> = {},
): RevisionRuntime {
  return {
    nowIso: required.nowIso,
    newId: optional.newId ?? randomUUID,
    hashJsonText: optional.hashJsonText ?? (text => createHash('sha256').update(text).digest('hex')),
  };
}
