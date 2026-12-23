import type { MutationActor } from "@jini-ai/core/contracts/events";
import { nowIso as kernelNowIso } from "@jini-ai/core/primitives";
import type { KernelOutboxAdapterDeps } from "../core/kernel-outbox.js";
import type { ContentLookupPort, EntryTermRepoPort, TaxonomyRepoPort, TaxonomyRevisionRepoPort, TaxonomyRevisionRow, Term, TermRepoPort } from "./write-contracts.js";
import type { UnassignableEntryTermRepoPort } from "./assignment-service.js";
import type { Taxonomy } from "./write-contracts.js";
import type { TaxonomyListPort, TermListPort } from "./list.js";

/**
 * @file In-memory adapters for the `taxonomy` package's write/list ports — same disclosed
 * rule-of-two-until-a-real-adapter-exists precedent as `features/content-types/repo.memory.ts`.
 */

export class InMemoryTaxonomyRepo implements TaxonomyRepoPort, TaxonomyListPort {
  private readonly rows = new Map<string, Taxonomy>();

  async insert(row: Taxonomy): Promise<unknown> {
    this.rows.set(row.id, { ...row });
    return row;
  }

  async findById({ id }: { id: string }): Promise<{ id: string; hierarchical: boolean; allowList?: string[] | undefined } | null> {
    const row = this.rows.get(id);
    return row ? { id: row.id, hierarchical: row.hierarchical } : null;
  }

  /** `ImportableTaxonomyRepoPort` — additive capability for `importTaxonomy`'s CAS check and
   * update-in-place, see `write-service.ts`'s doc comment on that interface. */
  async findByIdFull({ id }: { id: string }): Promise<Taxonomy | null> {
    const row = this.rows.get(id);
    return row ? { ...row } : null;
  }

  /** `ImportableTaxonomyRepoPort` — writes an existing row back in place, preserving its id. */
  async update(row: Taxonomy): Promise<unknown> {
    this.rows.set(row.id, { ...row });
    return row;
  }

  async list(): Promise<Taxonomy[]> {
    return [...this.rows.values()].map((row) => ({ ...row }));
  }

  /** `DeletableTaxonomyRepoPort` — additive capability for `deleteTaxonomy`, see
   * `write-service.ts`'s doc comment on that interface. */
  async delete({ id }: { id: string }): Promise<void> {
    this.rows.delete(id);
  }

  /**
   * `TransactionalRepoPort` — disclosed narrowing, not a silently-wrong implementation of a real
   * capability (same disclosure style as `noopStampWatermark` below): a plain in-process `Map` has
   * no rollback primitive to offer, and — unlike a real SQLite connection another OS process could
   * also be writing to — nothing else can observe or mutate this `Map` between two `await`s of a
   * single request's own call chain (Node drains the full microtask queue, including every
   * already-scheduled continuation of THIS call, before it services a different macrotask/request;
   * see `write-service.ts`'s `TransactionalRepoPort` doc for what this exists to prevent). So the
   * TOCTOU risk that port exists to close cannot arise against this adapter specifically. What is
   * NOT covered: a genuine mid-cascade exception (e.g. `deleteTaxonomy`'s second `terms.delete`
   * throwing) leaves whatever this call chain already wrote — across this Map and its SIBLING
   * `InMemoryTermRepo`/`InMemoryEntryTermRepo` instances — un-rolled-back, since no in-memory
   * transaction spans multiple independent `Map`s. In-memory mode is dev/test-only (`server/
   * app.ts`'s hermetic composition), never the host of a real workspace's real content, which is
   * why this gap is accepted here rather than closed.
   */
  async transaction<T>({ fn }: { fn: () => Promise<T> }): Promise<T> {
    return fn();
  }
}

export class InMemoryTermRepo implements TermRepoPort, TermListPort {
  private readonly rows = new Map<string, Term>();

  private mergeTail = Promise.resolve();

  async withMergeLock<T>({ fn }: { termIds: readonly string[]; fn: () => Promise<T> }): Promise<T> {
    const merge = this.mergeTail.then(fn);
    this.mergeTail = merge.then(() => undefined, () => undefined);
    return merge;
  }

  async insert(row: Term): Promise<unknown> {
    this.rows.set(row.id, { ...row });
    return row;
  }

  async update(row: Term): Promise<unknown> {
    this.rows.set(row.id, { ...row });
    return row;
  }

  async findById({ id }: { id: string }): Promise<{ id: string; taxonomyId: string; name?: string | undefined } | null> {
    const row = this.rows.get(id);
    return row ? { id: row.id, taxonomyId: row.taxonomyId, name: row.name } : null;
  }

  /** `ImportableTermRepoPort` — additive capability for `importTerm`'s CAS check, see
   * `write-service.ts`'s doc comment on that interface. */
  async findByIdFull({ id }: { id: string }): Promise<Term | null> {
    const row = this.rows.get(id);
    return row ? { ...row } : null;
  }

  async listByTaxonomy(params: { taxonomyId: string }): Promise<Term[]> {
    return [...this.rows.values()].filter((row) => row.taxonomyId === params.taxonomyId).map((row) => ({ ...row }));
  }

  /** Ancestor-chain lookup for `validation-chain.ts`'s `wouldCreateCycle` — not required by any
   * currently-wired route (reparent has no route this pass, design-spec.md §2.8), kept here so a
   * future reparent route has a ready-made `TermTreeLookup` to inject. */
  getParentId({ termId }: { termId: string }): string | null {
    return this.rows.get(termId)?.parentId ?? null;
  }

  /** `DeletableTermRepoPort` — additive capability for `deleteTerm`/`deleteTaxonomy`, see
   * `write-service.ts`'s doc comment on that interface. */
  async delete({ id }: { id: string }): Promise<void> {
    this.rows.delete(id);
  }

  /** `DeletableTermRepoPort.countChildren` — direct children only (one level), matching
   * `deleteTerm`'s guard (it does not recurse past the first level; a grandchild whose direct
   * parent is itself already blocked from deletion is caught when that intermediate term's own
   * delete is attempted). */
  async countChildren(params: { parentId: string }): Promise<number> {
    let count = 0;
    for (const row of this.rows.values()) {
      if (row.parentId === params.parentId) count += 1;
    }
    return count;
  }
}

export class InMemoryEntryTermRepo implements EntryTermRepoPort, UnassignableEntryTermRepoPort {
  private rows: Array<{ contentType: string; contentId: string; termId: string; addedAt: string }> = [];

  async upsert(row: { contentType: string; contentId: string; termId: string; addedAt: string }): Promise<unknown> {
    const existingIndex = this.rows.findIndex(
      (r) => r.contentType === row.contentType && r.contentId === row.contentId && r.termId === row.termId
    );
    if (existingIndex >= 0) {
      this.rows[existingIndex] = row;
    } else {
      this.rows.push(row);
    }
    return row;
  }

  async deleteByContent(params: { workspaceId: string; contentType: string; contentId: string }): Promise<number> {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => !(r.contentType === params.contentType && r.contentId === params.contentId));
    return before - this.rows.length;
  }

  /** Mirrors `SqliteEntryTermRepo.countOverlap` — see that method's doc comment for the full
   * rationale (an additive capability beyond the certified `EntryTermRepoPort`, needed by the
   * `mergeTerm` gated-mutation composition this dispatch wires). */
  async countOverlap(params: { fromTermId: string; intoTermId: string }): Promise<number> {
    const fromKeys = new Set(
      this.rows.filter((r) => r.termId === params.fromTermId).map((r) => `${r.contentType}::${r.contentId}`)
    );
    return this.rows.filter((r) => r.termId === params.intoTermId && fromKeys.has(`${r.contentType}::${r.contentId}`)).length;
  }

  /** Mirrors `SqliteEntryTermRepo.repointTerm`. */
  async repointTerm(params: { fromTermId: string; intoTermId: string }): Promise<{ repointedCount: number }> {
    const fromRows = this.rows.filter((r) => r.termId === params.fromTermId);
    for (const row of fromRows) {
      await this.upsert({ contentType: row.contentType, contentId: row.contentId, termId: params.intoTermId, addedAt: row.addedAt });
    }
    this.rows = this.rows.filter((r) => r.termId !== params.fromTermId);
    return { repointedCount: fromRows.length };
  }

  /** `AssignmentCountEntryTermRepoPort` — additive capability for `deleteTerm`/`deleteTaxonomy`'s
   * content-assignment guard, see `write-service.ts`'s doc comment on that interface. */
  async countByTerm(params: { termId: string }): Promise<number> {
    return this.rows.filter((r) => r.termId === params.termId).length;
  }

  /** `UnassignableEntryTermRepoPort` — additive capability for `unassignTerms` (A2, taxonomy
   * plan). Returns the number of rows actually removed (0 or 1, given `entry_terms_unique`'s
   * `(contentType, contentId, termId)` uniqueness) rather than throwing on a no-op — mirrors
   * `deleteByContent`'s own "return the removed count" convention. */
  async remove(row: { contentType: string; contentId: string; termId: string }): Promise<number> {
    const before = this.rows.length;
    this.rows = this.rows.filter(
      (r) => !(r.contentType === row.contentType && r.contentId === row.contentId && r.termId === row.termId)
    );
    return before - this.rows.length;
  }
}

export class InMemoryTaxonomyRevisionRepo implements TaxonomyRevisionRepoPort {
  readonly rows: TaxonomyRevisionRow[] = [];

  async insert(row: TaxonomyRevisionRow): Promise<unknown> {
    this.rows.push(row);
    return row;
  }
}

/**
 * In-memory `ContentLookupPort` — test-friendly, keyed by `(contentType, contentId)`, no real
 * `posts` table backing it. Seed content into `rows` directly (or via the constructor) before a
 * test exercises `assignTerms`'s content-join validation (Finding 1 fix,
 * TM-adr041-043-044-045-audit-001).
 */
export class InMemoryContentLookup implements ContentLookupPort {
  private readonly rows: Map<string, { workspaceId: string; kind: string }>;

  constructor(requiredArgs: Record<string, never>, optionalArgs: { seed?: Array<{ contentType: string; contentId: string; workspaceId: string; kind: string }> } = {}) {
    const { seed = [] } = optionalArgs;
    this.rows = new Map(seed.map((s) => [`${s.contentType}::${s.contentId}`, { workspaceId: s.workspaceId, kind: s.kind }]));
  }

  set({ contentType, contentId, value }: { contentType: string; contentId: string; value: { workspaceId: string; kind: string } }): void {
    this.rows.set(`${contentType}::${contentId}`, value);
  }

  async resolve(params: { contentType: string; contentId: string }): Promise<{ workspaceId: string; kind: string } | null> {
    return this.rows.get(`${params.contentType}::${params.contentId}`) ?? null;
  }
}

/** No-op `stampWatermark` — `WriteServiceDeps.stampWatermark` is required (not optional, unlike
 * `content-types`/`entries`' own watermark ports), but this package has no SQLite adapter yet
 * (this file's header) so there is no real watermark row to advance. Disclosed stand-in, not a
 * silently-wrong implementation of a real capability. */
export function noopStampWatermark(): void {}

/** Adapts a real `core/ports` `OutboxPort` into the loose `{enqueue(event: unknown)}` shape
 * `taxonomy/write-service.ts` declares locally. That package's own event objects already carry
 * `name`/`occurredAt` at their top level (unlike `content-types`/`entries`' nested-`payload`
 * shape), so this wrapper forwards them as the full event payload rather than re-nesting.
 * Taxonomy is the case that rules out reading the tenant off the event: its own event objects
 * (`{name, taxonomyId, actorId, occurredAt}`) carry no `workspaceId` at all. See
 * `core/kernel-outbox.ts` for the full tenant-boundary rationale. */
export function toTaxonomyOutbox(deps: KernelOutboxAdapterDeps): { enqueue: ({ event }: { event: unknown }) => Promise<void> } {
  return {
    enqueue: async ({ event }) => {
      const record = event as Record<string, unknown>;
      const name = typeof record.name === "string" ? record.name : "taxonomy.event";
      const occurredAt = typeof record.occurredAt === "string" ? record.occurredAt : kernelNowIso({ clock: deps.clock });
      // A writer-stamped actor is lifted onto the event envelope so the outbox serializer keeps its
      // kind; an event without one stays unattributed rather than defaulting to any kind.
      const actor = record.actor as MutationActor | undefined;
      await deps.outbox.enqueue({ id: deps.idGen.newId(), workspaceId: deps.workspaceId, name, occurredAt, payload: record, ...(actor ? { actorId: actor.id, actor } : {}) });
    },
  };
}
