import type { BlobJournalIdentity, BlobPurgeReason } from "@jini-ai/core/contracts/blob-gc";
import type { AssetRenditionRecord } from "./types.js";

/**
 * @file The blob-GC journal's provenance contract (p11 J1c) as a pure purge-side
 * plan of which derived keys to journal. It never touches storage or performs a sweep.
 *
 * Why a rendition carries its OWN digest: a rendition's bytes are content-addressed by the output
 * hash, so the same bytes can be another asset's original or another rendition. Journaling a
 * derived key under its source media digest would make the collector's ownership re-check look at
 * the wrong bytes and could unlink a file a second owner still holds.
 */

const SHA256_HEX = /^[0-9a-f]{64}$/;

export interface RenditionJournalPlan {
  /** Distinct derived keys with a recorded own digest, ready to journal with the purge reason. */
  readonly renditions: BlobJournalIdentity[];
  /** Derived keys with no (or a conflicting) recorded digest: keep/report, never journaled eligible. */
  readonly unverifiedKeys: string[];
}

/** Keep one agreed digest per derived key; undefined is absorbing after missing/conflicting rows. */
function digestsByDerivedKey({ originalKey, renditions }: { originalKey: string; renditions: readonly Pick<AssetRenditionRecord, "storageKey" | "sha256">[] }, _optional = {}) {
  const byKey = new Map<string, string | undefined>();
  for (const row of renditions) {
    if (row.storageKey === originalKey) continue;
    const agrees = !byKey.has(row.storageKey) || byKey.get(row.storageKey) === row.sha256;
    byKey.set(row.storageKey, agrees ? row.sha256 : undefined);
  }
  return byKey;
}

/**
 * Plan the rendition half of a purge/rollback journal write.
 * @returns one identity per distinct derived key whose rows agree on one valid digest; every other
 * derived key is listed as unverified. The `reason` is omitted (legacy, keep/report) when absent.
 * @complexity O(r) in the asset's rendition rows.
 * @example planRenditionJournal({ workspaceId, original: { storageKey }, reason: "owner-purge", renditions })
 */
export function planRenditionJournal(
  required: { workspaceId: string; original: { storageKey: string }; reason?: BlobPurgeReason | undefined; renditions: readonly Pick<AssetRenditionRecord, "storageKey" | "sha256">[] },
  _optional: Record<string, never> = {},
): RenditionJournalPlan {
  const plan: RenditionJournalPlan = { renditions: [], unverifiedKeys: [] };
  for (const [storageKey, sha256] of digestsByDerivedKey({ originalKey: required.original.storageKey, renditions: required.renditions })) {
    if (sha256 === undefined || !SHA256_HEX.test(sha256)) {
      plan.unverifiedKeys.push(storageKey);
      continue;
    }
    plan.renditions.push({ workspaceId: required.workspaceId, storageKey, sha256, role: "rendition",
      ...(required.reason === undefined ? {} : { reason: required.reason }) });
  }
  return plan;
}
