/**
 * @file In-memory `TrashRepoPort` (rule-of-two adapter #1), mirroring the convention
 * host in-memory repository conventions established: a real adapter used by tests, not a stub.
 *
 * Ordering, the lazy `purge_after` filter and the keyset cursor are implemented here the same way
 * persistent adapters implement them, and both share this package's cursor codec, so a test that passes against
 * this double is testing the behaviour the durable adapter has.
 */
import { decodeTrashCursor, encodeTrashCursor } from "./cursor.js";
import type { TrashEntityType, TrashItem, TrashPage, TrashRepoPort, TrashSweepClaim } from "./ports.js";

function identityKey({ workspaceId, entityType, entityId }: Pick<TrashItem, "workspaceId" | "entityType" | "entityId">): string {
  return `${workspaceId}\u0000${entityType}\u0000${entityId}`;
}

/**
 * Newest first, `id` breaking ties so the keyset cursor is total. @complexity O(1).
 *
 * The `id` comparison is written branch-free. Stored rows are keyed by `id`, so distinct rows
 * never share one; comparing a matching cursor still yields `0`, excluded by strict pagination.
 * The two-argument signature is Array.sort's comparator contract; cursor filtering reuses it.
 */
function compareDesc(a: Pick<TrashItem, "trashedAt" | "id">, b: Pick<TrashItem, "trashedAt" | "id">): number {
  if (a.trashedAt !== b.trashedAt) {
    return a.trashedAt < b.trashedAt ? 1 : -1;
  }

  return Number(a.id < b.id) - Number(a.id > b.id);
}

export class InMemoryTrashRepo implements TrashRepoPort {
  constructor(_required: Record<string, never>) { }
  private readonly rows = new Map<string, TrashItem>();
  private readonly leases = new Map<string, string>();
  /** Test-only view of everything stored, including expired rows the list hides. */
  all(_required: Record<string, never>): TrashItem[] {
    return [...this.rows.values()].sort(compareDesc);
  }
  /** @complexity O(n) over stored rows (the identity scan); n is a test fixture. */
  async insert({ row }: { row: TrashItem; }): Promise<void> {
    if (this.findRaw(row)) return; // INSERT OR IGNORE against `trashed_items_identity_unique`
    this.rows.set(row.id, { ...row });
  }

  async findByEntity(required: { workspaceId: string; entityType: TrashEntityType; entityId: string; }): Promise<TrashItem | null> {
    const row = this.findRaw(required);
    return row ? { ...row } : null;
  }

  private findRaw(required: Pick<TrashItem, "workspaceId" | "entityType" | "entityId">): TrashItem | null {
    const wanted = identityKey(required);
    for (const row of this.rows.values()) {
      if (identityKey(row) === wanted) return row;
    }
    return null;
  }

  async findByIds(required: { workspaceId: string; ids: readonly string[]; }): Promise<TrashItem[]> {
    return required.ids
      .map((id) => this.rows.get(id))
      .filter((row): row is TrashItem => row !== undefined && row.workspaceId === required.workspaceId)
      .map((row) => ({ ...row }));
  }

  async deleteById(required: { workspaceId: string; id: string; }): Promise<void> {
    const row = this.rows.get(required.id);
    if (row && row.workspaceId === required.workspaceId) {
      this.rows.delete(required.id);
      this.leases.delete(required.id);
    }
  }

  async deleteByEntity(required: { workspaceId: string; entityType: TrashEntityType; entityId: string; }): Promise<void> {
    const found = await this.findByEntity(required);
    if (found) {
      this.rows.delete(found.id);
      this.leases.delete(found.id);
    }
  }
  /** @complexity O(n log n) — sorts the workspace's rows; fixture-sized by construction. */
  async list(required: {
    workspaceId: string;
    now: string;
    limit: number;
  }, optional: { entityTypes?: readonly TrashEntityType[]; cursor?: string | null; } = {}): Promise<TrashPage> {
    const after = decodeTrashCursor({ cursor: optional.cursor });
    const types = optional.entityTypes && optional.entityTypes.length > 0 ? new Set(optional.entityTypes) : null;

    const matched = [...this.rows.values()]
      .filter((row) => row.workspaceId === required.workspaceId)

      // Expired rows vanish immediately on list, even if a sweeper has never run in this host.
      .filter((row) => row.purgeAfter > required.now)
      .filter((row) => (types ? types.has(row.entityType) : true))
      .sort(compareDesc)
      .filter((row) => !after || compareDesc(row, after) > 0);

    const items = matched.slice(0, required.limit).map((row) => ({ ...row }));
    const last = items.at(-1);
    const nextCursor = matched.length > required.limit && last ? encodeTrashCursor(last) : null;
    return { items, nextCursor };
  }
  /** @complexity O(n log n). */
  async claimDue(required: { now: string; leaseOwner: string; leaseUntil: string; limit: number; }): Promise<TrashSweepClaim[]> {
    const due = [...this.rows.values()]
      .filter((row) => row.purgeAfter <= required.now)
      .filter((row) => {
        const lease = this.leases.get(row.id);
        return lease === undefined || lease <= required.now;
      })
      .sort((a, b) => {
        if (a.purgeAfter < b.purgeAfter) {
          return -1;
        }
        return a.purgeAfter > b.purgeAfter ? 1 : 0;
      })
      .slice(0, required.limit);

    for (const row of due) {
      this.leases.set(row.id, required.leaseUntil);
    }

    return due.map((row) => ({
      id: row.id,
      workspaceId: row.workspaceId,
      entityType: row.entityType,
      entityId: row.entityId,
      entityVersion: row.entityVersion,
    }));
  }

  async releaseLease(required: { id: string; }): Promise<void> {
    this.leases.delete(required.id);
  }
}
