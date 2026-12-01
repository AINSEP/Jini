/**
 * @file `TrashAdapter` for media assets. Marker: `media.status` (`"active" | "trashed"`).
 *
 * `hide`/`unhide` are plain column SQL against `content.db` — the `media` table is part of this
 * repo's Drizzle schema even though the media WRITE SERVICE lives in `@jini-ai/cms`, so no Jini
 * change is needed to move the marker.
 *
 * `purge` is the exception and is injected. Removing a media row is not just a row delete: blob and
 * rendition rows hang off it and the blob store holds bytes on disk. `@jini-ai/cms`'s `purgeMedia`
 * already owns that ladder (rendition rows, then the media row, then the blob-GC tombstone pass),
 * so the composition root binds it in rather than this file reimplementing it in SQL and silently
 * orphaning bytes.
 */
import type { TrashAdapter, TrashMarkerResult, TrashPurgeOutcome } from "../../index.js";
import { flipMarker, lazyKernel, readVersion } from "./marker-sql.js";
import type { MarkerStore } from "./marker-sql.js";
import { loose } from "../../sql/index.js";

export const MEDIA_ENTITY_TYPE = "media";

const MEDIA_TABLE = "media";
const MEDIA_HIDDEN_STATUS = "trashed";
const MEDIA_LIVE_STATUS = "active";

export interface MediaTrashAdapterDeps<DB> {
  /** The content kernel, or (while call sites still hold one) the `content.db` handle. */
  db: MarkerStore<DB>;
  isReferencedError(required: { error: unknown }, optional?: Record<string, never>): boolean;
  /**
   * Bound at the composition root to `@jini-ai/cms`'s `purgeMedia`. Resolves `"already-gone"` for
   * an asset that is no longer there rather than throwing, so a sweeper retry is free.
   */
  purgeAsset(required: { workspaceId: string; entityId: string }): Promise<void>;
  /**
   * Told of each committed trash or restore INSIDE the marker flip's transaction (P10-M5.T2), so what
   * it writes (an outbox row) commits or rolls back with the flip. Purge reports through the media
   * repo's own sink, since `purgeAsset` deletes the row there.
   */
  changes?: { changed(required: { workspaceId: string; mediaId: string; kind: string; marker: string }): Promise<void> };
}

/**
 * The marker flip and its change report as ONE transaction (nested `transaction()` joins). Only a
 * flip that moved the row reports; the marker names the version and time it wrote.
 * @complexity O(1) plus the sink.
 */
async function flipAndReport<DB>(required: { at: string; flip: () => Promise<TrashMarkerResult>; workspaceId: string; entityId: string }, deps: { kernel: () => MarkerStore<DB>; changes?: MediaTrashAdapterDeps<DB>["changes"] }): Promise<TrashMarkerResult> {
  const k = deps.kernel();
  return k.transaction(async () => {
    // A retry with the same `at` is a no-op flip: the version must move for it to report.
    const before = await readVersion({ table: MEDIA_TABLE, kernel: k, workspaceId: required.workspaceId, entityId: required.entityId });
    const result = await required.flip();
    if (!result.ok || !deps.changes) return result;
    const row = await k.run((db) => loose(db).selectFrom("media").select(["kind", "version", "updated_at"])
      .where("workspace_id", "=", required.workspaceId).where("id", "=", required.entityId).executeTakeFirst());
    if (!row || Number(row.version) === before) return result;
    if (typeof row.kind === "string" && typeof row.updated_at === "string" && row.updated_at === required.at) {
      await deps.changes.changed({ workspaceId: required.workspaceId, mediaId: required.entityId, kind: row.kind, marker: `v${Number(row.version)}:${row.updated_at}` });
    }
    return result;
  });
}

/** @complexity O(1) to build. */
export function createMediaTrashAdapter<DB>(deps: MediaTrashAdapterDeps<DB>, _optional: Record<string, never> = {}): TrashAdapter {
  const kernel = lazyKernel({ store: deps.db });

  const transition = ({ input, status }: { input: Parameters<TrashAdapter["hide"]>[0]; status: typeof MEDIA_HIDDEN_STATUS | typeof MEDIA_LIVE_STATUS }) =>
    flipAndReport({ at: input.at, workspaceId: input.workspaceId, entityId: input.entityId, flip: () => flipMarker({
      kernel: kernel(),
      table: MEDIA_TABLE,
      set: { status, updated_at: input.at },
      from: { column: "status", op: "<>", value: status },
      workspaceId: input.workspaceId,
      entityId: input.entityId,
      expectedVersion: input.expectedVersion,
    }) }, { kernel, ...(deps.changes ? { changes: deps.changes } : {}) });

  return {
    entityType: MEDIA_ENTITY_TYPE,
    hide: input => transition({ input, status: MEDIA_HIDDEN_STATUS }),
    unhide: input => transition({ input, status: MEDIA_LIVE_STATUS }),

    /**
     * Version check first, THEN the injected blob-aware purge.
     *
     * Checked rather than folded into a `DELETE … AND version = ?` because the row deletion itself
     * belongs to `purgeMedia`; doing the compare here keeps "a restore always beats a purge" true
     * without this adapter having to own the blob ladder.
     *
     * @complexity O(1) plus `purgeAsset`.
     */
    async purge(required): Promise<TrashPurgeOutcome> {
      const version = await readVersion({ table: MEDIA_TABLE, kernel: kernel(), workspaceId: required.workspaceId, entityId: required.entityId });
      if (version === undefined) return "already-gone";
      if (required.expectedVersion !== null && version !== required.expectedVersion) return "version-changed";
      try {
        await deps.purgeAsset({ workspaceId: required.workspaceId, entityId: required.entityId });
      } catch (error) {
        if (deps.isReferencedError({ error })) return "still-referenced";
        throw error;
      }
      return (await readVersion({ table: MEDIA_TABLE, kernel: kernel(), workspaceId: required.workspaceId, entityId: required.entityId })) === undefined ? "purged" : "version-changed";
    },
  };
}
