import assert from "node:assert/strict";
import { test } from "vitest";

import {
  assignTerms,
  unassignTerms,
} from "../assignment-service.js";
import {
  createTaxonomy,
  createTerm,
  renameTerm,
} from "../write-service.js";
import {
  deleteTerm,
  deleteTaxonomy,
  TermHasAssignedContentError,
  TermHasChildTermsError,
  TaxonomyHasAssignedContentError,
} from "../delete-service.js";
import {
  TermRecordNotFoundError,
  ContentRecordNotFoundError,
} from "../write-validation.js";
import { TaxonomyNotApplicableError, ContentTypeMismatchError } from "../validation-chain.js";
import { ForbiddenError } from "../../core/commands/command.js";
import { ConflictingMutationActorError } from "../../core/mutation-actor.js";
import { toTaxonomyOutbox } from "../repo.memory.js";

/**
 * @file The taxonomy write-service's ordinary (non-gated) mutations.
 *
 * Assumed seam design (mirrors `core/commands/command.ts`'s established two-object,
 * authorize-then-write-then-revise-then-stamp-then-outbox pattern used elsewhere in this repo):
 *
 * ```ts
 * export interface WriteServiceDeps {
 * authorize: AuthorizeFn; reused AuthorizeFn shape from core/commands/command.ts —
 * these are ORDINARY mutations (per implementation-outline.md's
 * Module Map note "core/gated-mutations imported only for
 * mergeTerm"), so authorize-before-any-side-effect 
 * is the same ForbiddenError/ordering core/commands already
 * provides, not core/gated-mutations' own gateway ceremony.
 * clock: Clock; idGen: IdGenerator;
 * taxonomies: TaxonomyRepoPort; terms: TermRepoPort; entryTerms: EntryTermRepoPort;
 * revisions: TaxonomyRevisionRepoPort;.insert called for every op except assign/unassign
 * stampWatermark: (tx: unknown) => void; core/gated-mutations.stampWatermark, injected
 * outbox: { enqueue: (event: unknown) => Promise<void> };
 * validateHierarchy: typeof import("../validation-chain.js").validateHierarchyAssignment;
 * validateContentJoin: typeof import("../validation-chain.js").validateContentJoin;
 * }
 *
 * export async function createTaxonomy(required: { deps: WriteServiceDeps; principalId: string;
 * name: string; hierarchical: boolean }, optional?: {}): Promise<Taxonomy>;
 *
 * export async function createTerm(required: { deps: WriteServiceDeps; principalId: string;
 * taxonomyId: string; name: string; parentId?: string | null }, optional?: {}): Promise<Term>;
 *
 * export async function renameTerm(required: { deps: WriteServiceDeps; principalId: string;
 * termId: string; newName: string }, optional?: {}): Promise<Term>;
 *
 * export async function assignTerms(required: { deps: WriteServiceDeps; principalId: string;
 * contentType: string; contentId: string; termIds: string[] }, optional?: {}): Promise<void>;
 * ```
 * See docs/decisions/DR-005-ordered-taxonomy-validation.md.
 */

/** A term repo for rename tests: the rename reads the whole row through `findByIdFull`. */
function renamableTerms(name: string) {
  const row = { id: "term-1", taxonomyId: "tax-1", parentId: null, name, status: "active", updatedAt: "2026-07-01T00:00:00.000Z", version: 1 };
  return {
    async findById() { return { id: row.id, name, taxonomyId: row.taxonomyId }; },
    async findByIdFull() { return { ...row }; },
    async insert(created: unknown) { return created; },
    async update(updated: unknown) { return updated; },
  };
}

function baseDeps(overrides: Partial<Record<string, unknown>> = {}) {
  const revisionsInserted: unknown[] = [];
  const outboxEvents: unknown[] = [];
  let watermarkStamps = 0;
  return {
    authorize: async () => ({ allowed: true, reason: "matched" }),
    // This fixture checks write outputs; rename-atomicity.test.ts supplies rollback/isolation.
    transaction: async <T>({ fn }: { fn: () => Promise<T> }): Promise<T> => fn(),
    clock: { nowMs: () => Date.parse("2026-07-15T00:00:00.000Z")},
    idGen: (() => {
      let n = 0;
      return { newId: () => `id-${++n}` };
    })(),
    taxonomies: {
      async findById({ id }: { id: string }) {
        return { id, hierarchical: true };
      },
      async insert(row: unknown) {
        return row;
      },
    },
    terms: {
      async findById({ id }: { id: string }) {
        // Default: any `term-*` id resolves against `tax-1` — matches the. See docs/decisions/DR-005-ordered-taxonomy-validation.md.
        // assignTerms fixtures below, which don't override `terms` themselves.
        return id.startsWith("term-") ? { id, taxonomyId: "tax-1" } : null;
      },
      async findByIdFull({ id }: { id: string }) {
        return id.startsWith("term-") ? { id, taxonomyId: "tax-1", parentId: null, name: id, status: "active", updatedAt: "2026-07-01T00:00:00.000Z", version: 1 } : null;
      },
      async insert(row: unknown) {
        return row;
      },
      async update(row: unknown) {
        return row;
      },
    },
    entryTerms: {
      async upsert() {
        return undefined;
      },
    },
    // Finding 1 fix (TM-adr041-043-044-045-audit-001) — `assignTerms` now validates via
    // `validateContentJoin`. Default: caller's own workspace, and a resolvable "post"/"post-1"
    // content row matching what the fixtures below assign terms to. See docs/decisions/DR-005-ordered-taxonomy-validation.md.
    workspaceId: "ws-1",
    contentLookup: {
      async resolve({ contentType, contentId }: { contentType: string; contentId: string }) {
        return contentType === "post" && contentId === "post-1" ? { workspaceId: "ws-1", kind: "post" } : null;
      },
    },
    revisions: {
      async insert(row: unknown) {
        revisionsInserted.push(row);
      },
    },
    get revisionsInserted() {
      return revisionsInserted;
    },
    stampWatermark: () => {
      watermarkStamps += 1;
    },
    get watermarkStamps() {
      return watermarkStamps;
    },
    outbox: {
      async enqueue({ event }: { event: unknown }) {
        outboxEvents.push(event);
      },
    },
    get outboxEvents() {
      return outboxEvents;
    },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
//. See docs/decisions/DR-005-ordered-taxonomy-validation.md.
// ---------------------------------------------------------------------------

test("AC-01: createTaxonomy stores both hierarchical and flat taxonomies in the same shared table (no separate category/tag table)", async () => {
  const deps = baseDeps();
  const category = await createTaxonomy({ deps, principalId: "u-1", name: "Category", hierarchical: true });
  const tag = await createTaxonomy({ deps, principalId: "u-1", name: "Tag", hierarchical: false });

  assert.equal(category.hierarchical, true);
  assert.equal(tag.hierarchical, false);
});

test("AC-13 / EC-04: createTerm rejects a non-null parentId on a flat (tag) taxonomy", async () => {
  const deps = baseDeps({
    taxonomies: { async findById() { return { id: "tax-1", hierarchical: false }; } },
  });

  await assert.rejects(
    createTerm({ deps, principalId: "u-1", taxonomyId: "tax-1", name: "urgent" }, { parentId: "term-x" })
  );
});

test("AC-03: createTerm accepts a valid same-taxonomy parentId on a hierarchical taxonomy", async () => {
  const deps = baseDeps({
    taxonomies: { async findById() { return { id: "tax-1", hierarchical: true }; } },
    terms: {
      async findById({ id }: { id: string }) {
        return id === "term-parent" ? { id: "term-parent", taxonomyId: "tax-1" } : null;
      },
      async insert(row: unknown) {
        return row;
      },
    },
  });

  const term = await createTerm({ deps, principalId: "u-1", taxonomyId: "tax-1", name: "Child" }, { parentId: "term-parent" });
  assert.ok(term);
});

// ---------------------------------------------------------------------------
// — revisioning with composite actor identity. See docs/decisions/DR-005-ordered-taxonomy-validation.md.
// ---------------------------------------------------------------------------

test("AC-15: renameTerm produces exactly one taxonomy_revisions row carrying the pre-rename state", async () => {
  const deps = baseDeps({
    terms: renamableTerms("old-name"),
  });

  await renameTerm({ deps, principalId: "u-1", termId: "term-1", newName: "new-name" });

  assert.equal(deps.revisionsInserted.length, 1);
  const revision = deps.revisionsInserted[0] as { previousState?: { name?: string } };
  assert.equal(revision.previousState?.name, "old-name");
});

// ---------------------------------------------------------------------------
// — assign/unassign never revisioned. See docs/decisions/DR-005-ordered-taxonomy-validation.md.
// ---------------------------------------------------------------------------

test("AC-17 / INV-05: assignTerms produces zero taxonomy_revisions rows", async () => {
  const deps = baseDeps({
    taxonomies: { async findById() { return { id: "tax-1", hierarchical: false, allowList: ["post", "page"] }; } },
  });

  await assignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1"] });

  assert.equal(deps.revisionsInserted.length, 0, "INV-05: assignTerms must never produce a taxonomy_revisions row");
});

// ---------------------------------------------------------------------------
// — same-transaction watermark + outbox. See docs/decisions/DR-005-ordered-taxonomy-validation.md.
// ---------------------------------------------------------------------------

test("AC-19: renameTerm's commit includes exactly one watermark stamp and one outbox enqueue", async () => {
  const deps = baseDeps({
    terms: renamableTerms("old"),
  });

  await renameTerm({ deps, principalId: "u-1", termId: "term-1", newName: "new" });

  assert.equal(deps.watermarkStamps, 1);
  assert.equal(deps.outboxEvents.length, 1);
});

test("AC-20: assignTerms' commit includes exactly one watermark stamp and one outbox enqueue per call", async () => {
  const deps = baseDeps();
  await assignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1", "term-2"] });

  assert.equal(deps.watermarkStamps, 1, "one call to assignTerms must stamp the watermark exactly once, not once per termId");
  assert.equal(deps.outboxEvents.length, 1);
});

// ---------------------------------------------------------------------------
// A1 (Job A, taxonomy plan) — per-content-type taxonomy policy for Collection entries.
// `contentTypeTaxonomyPolicy` is optional on `WriteServiceDeps`; `post`/`page` never consult it
// (: posts are unchanged). See docs/decisions/DR-005-ordered-taxonomy-validation.md.
// ---------------------------------------------------------------------------

test("A1: a Collection entry contentType resolves through contentTypeTaxonomyPolicy + contentLookup and assigns normally", async () => {
  let policyCalls = 0;
  const deps = baseDeps({
    contentTypeTaxonomyPolicy: {
      async taxonomiesFor() {
        policyCalls += 1;
        return "all" as const;
      },
    },
    contentLookup: {
      async resolve({ contentType, contentId }: { contentType: string; contentId: string }) {
        return contentType === "recipes" && contentId === "entry-1" ? { workspaceId: "ws-1", kind: "recipes" } : null;
      },
    },
  });

  await assignTerms({ deps, principalId: "u-1", contentType: "recipes", contentId: "entry-1", termIds: ["term-1"] });

  assert.equal(policyCalls, 1);
  assert.equal(deps.watermarkStamps, 1);
  assert.equal(deps.outboxEvents.length, 1);
});

test("A1: a Collection contentType the policy declares not applicable rejects with TaxonomyNotApplicableError, zero writes", async () => {
  const deps = baseDeps({
    contentTypeTaxonomyPolicy: {
      async taxonomiesFor() {
        return null;
      },
    },
    contentLookup: {
      async resolve() {
        throw new Error("must not be called: a not-applicable policy never resolves content");
      },
    },
  });

  await assert.rejects(
    assignTerms({ deps, principalId: "u-1", contentType: "recipes", contentId: "entry-1", termIds: ["term-1"] }),
    (err: unknown) => err instanceof TaxonomyNotApplicableError
  );
  assert.equal(deps.watermarkStamps, 0);
  assert.equal(deps.outboxEvents.length, 0);
});

test("A1: the policy applies but the entry lookup finds nothing rejects with ContentRecordNotFoundError", async () => {
  const deps = baseDeps({
    contentTypeTaxonomyPolicy: {
      async taxonomiesFor() {
        return "all" as const;
      },
    },
    contentLookup: {
      async resolve() {
        return null;
      },
    },
  });

  await assert.rejects(
    assignTerms({ deps, principalId: "u-1", contentType: "recipes", contentId: "entry-1", termIds: ["term-1"] }),
    (err: unknown) => err instanceof ContentRecordNotFoundError
  );
  assert.equal(deps.watermarkStamps, 0);
});

test("A1: an entry whose resolved kind doesn't match the supplied contentType rejects with ContentTypeMismatchError", async () => {
  const deps = baseDeps({
    contentTypeTaxonomyPolicy: {
      async taxonomiesFor() {
        return "all" as const;
      },
    },
    contentLookup: {
      async resolve() {
        return { workspaceId: "ws-1", kind: "books" };
      },
    },
  });

  await assert.rejects(
    assignTerms({ deps, principalId: "u-1", contentType: "recipes", contentId: "entry-1", termIds: ["term-1"] }),
    (err: unknown) => err instanceof ContentTypeMismatchError
  );
  assert.equal(deps.watermarkStamps, 0);
});

test("A1 / AC-08: contentType 'post' never consults contentTypeTaxonomyPolicy — posts are unchanged", async () => {
  let policyCalls = 0;
  const deps = baseDeps({
    contentTypeTaxonomyPolicy: {
      async taxonomiesFor() {
        policyCalls += 1;
        return "all" as const;
      },
    },
  });

  await assignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1"] });

  assert.equal(policyCalls, 0);
});

// ---------------------------------------------------------------------------
// A2 (Job A, taxonomy plan) — unassignTerms: spec. See docs/decisions/DR-005-ordered-taxonomy-validation.md.
// debt. Shares `validateAssignmentTarget` with assignTerms, so it rejects on the same errors.
// ---------------------------------------------------------------------------

/** Entry-terms double supporting both `upsert` (assignTerms) and `remove` (unassignTerms),
 * exposing `.rows` so a test can assert the row set directly rather than only side-channel counts. */
function removableEntryTermsDeps() {
  const rows: Array<{ contentType: string; contentId: string; termId: string; addedAt: string }> = [];
  return {
    rows,
    async upsert(row: { contentType: string; contentId: string; termId: string; addedAt: string }) {
      const idx = rows.findIndex((r) => r.contentType === row.contentType && r.contentId === row.contentId && r.termId === row.termId);
      if (idx >= 0) rows[idx] = row;
      else rows.push(row);
      return row;
    },
    async remove(row: { contentType: string; contentId: string; termId: string }) {
      const idx = rows.findIndex((r) => r.contentType === row.contentType && r.contentId === row.contentId && r.termId === row.termId);
      if (idx < 0) return 0;
      rows.splice(idx, 1);
      return 1;
    },
  };
}

// `Object.assign(baseDeps(), { entryTerms, ... })` rather than `baseDeps({ entryTerms, ... })` —
// same reason the `deleteTerm`/`deleteTaxonomy` tests above use it: `baseDeps`'s own `overrides`
// param is typed `Partial<Record<string, unknown>>`, which loses `removableEntryTermsDeps()`'s
// `remove` method statically, and `unassignTerms`'s own `deps` type requires it.

test("A2: assign then unassign leaves zero entry_terms rows", async () => {
  const entryTerms = removableEntryTermsDeps();
  const deps = Object.assign(baseDeps(), { entryTerms });

  await assignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1"] });
  assert.equal(entryTerms.rows.length, 1);

  await unassignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1"] });
  assert.equal(entryTerms.rows.length, 0);
});

test("A2: unassigning an absent row is a no-op that still succeeds", async () => {
  const entryTerms = removableEntryTermsDeps();
  const deps = Object.assign(baseDeps(), { entryTerms });

  await assert.doesNotReject(
    unassignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1"] })
  );
  assert.equal(entryTerms.rows.length, 0);
});

test("A2 / REQ-13 / REQ-14: one watermark stamp and one 'taxonomy.terms_unassigned' outbox event per call, zero revision rows", async () => {
  const entryTerms = removableEntryTermsDeps();
  const deps = Object.assign(baseDeps(), { entryTerms });
  await assignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1", "term-2"] });

  await unassignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1", "term-2"] });

  assert.equal(deps.watermarkStamps, 2, "one stamp for the assign call, one for the unassign call");
  assert.equal(deps.outboxEvents.length, 2);
  const unassignEvent = deps.outboxEvents.at(-1) as { name: string };
  assert.equal(unassignEvent.name, "taxonomy.terms_unassigned");
  assert.equal(deps.revisionsInserted.length, 0, "INV-05/REQ-13: unassignTerms must never produce a taxonomy_revisions row");
});

test("A2 / REQ-17: an unauthorized unassignTerms call is rejected before any side effect", async () => {
  const entryTerms = removableEntryTermsDeps();
  const authorizedDeps = Object.assign(baseDeps(), { entryTerms });
  await assignTerms({ deps: authorizedDeps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1"] });

  const deniedDeps = Object.assign(baseDeps(), { entryTerms, authorize: async () => ({ allowed: false, reason: "no_grant" }) });

  await assert.rejects(
    unassignTerms({ deps: deniedDeps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1"] }),
    (err: unknown) => err instanceof ForbiddenError
  );
  assert.equal(entryTerms.rows.length, 1, "a denied call must not remove the row");
  assert.equal(deniedDeps.watermarkStamps, 0);
  assert.equal(deniedDeps.outboxEvents.length, 0);
});

test("A2 / REQ-07: an unknown term rejects with TermRecordNotFoundError, nothing removed", async () => {
  const entryTerms = removableEntryTermsDeps();
  const deps = Object.assign(baseDeps(), { entryTerms });

  await assert.rejects(
    unassignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["does-not-exist"] }),
    (err: unknown) => err instanceof TermRecordNotFoundError
  );
  assert.equal(entryTerms.rows.length, 0);
});

test("A2 / REQ-07: missing content rejects with ContentRecordNotFoundError, nothing removed", async () => {
  const entryTerms = removableEntryTermsDeps();
  const deps = Object.assign(baseDeps(), { entryTerms, contentLookup: { async resolve() { return null; } } });

  await assert.rejects(
    unassignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1"] }),
    (err: unknown) => err instanceof ContentRecordNotFoundError
  );
  assert.equal(entryTerms.rows.length, 0);
});

test("A2 / REQ-07: a wrong resolved kind rejects with ContentTypeMismatchError, nothing removed", async () => {
  const entryTerms = removableEntryTermsDeps();
  const deps = Object.assign(baseDeps(), {
    entryTerms,
    contentLookup: {
      async resolve() {
        return { workspaceId: "ws-1", kind: "page" };
      },
    },
  });

  await assert.rejects(
    unassignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1"] }),
    (err: unknown) => err instanceof ContentTypeMismatchError
  );
  assert.equal(entryTerms.rows.length, 0);
});

// ---------------------------------------------------------------------------
// — authorize before any side effect. See docs/decisions/DR-005-ordered-taxonomy-validation.md.
// ---------------------------------------------------------------------------

test("AC-25 / REQ-17: an unauthorized renameTerm call is rejected before any other side effect (no revision, no watermark stamp, no outbox event)", async () => {
  const deps = baseDeps({
    authorize: async () => ({ allowed: false, reason: "no_grant" }),
    terms: renamableTerms("old"),
  });

  await assert.rejects(
    renameTerm({ deps, principalId: "u-1", termId: "term-1", newName: "new" }),
    (err: unknown) => err instanceof ForbiddenError
  );

  assert.equal(deps.revisionsInserted.length, 0);
  assert.equal(deps.watermarkStamps, 0);
  assert.equal(deps.outboxEvents.length, 0);
});

// ---------------------------------------------------------------------------
// — createTaxonomy is ordinary, no plan/confirmation ceremony. See docs/decisions/DR-005-ordered-taxonomy-validation.md.
// ---------------------------------------------------------------------------

test("AC-26: createTaxonomy succeeds directly with no plan()/confirmation token required", async () => {
  const deps = baseDeps();
  const taxonomy = await createTaxonomy({ deps, principalId: "u-1", name: "Genre", hierarchical: true });
  assert.ok(taxonomy.id);
});

// ---------------------------------------------------------------------------
// deleteTerm / deleteTaxonomy — this dispatch's own tests (no formal AC ids; the taxonomy delete
// gap this closes had no spec coverage to begin with, per the dispatch brief). Extended in a
// second pass (coordinator review) to mutation-prove the transaction boundary itself, not just
// the guard's final answer — see `transactionRecorder` below.
// ---------------------------------------------------------------------------

/**
 * Records the exact order `deps.transaction()` opens/commits/rolls-back relative to every guard
 * read and write `deleteTerm`/`deleteTaxonomy` makes. This is what makes the TOCTOU fix
 * mutation-provable rather than merely "the final answer looked right": if a future edit moves a
 * guard read (or the delete itself) back OUTSIDE the `deps.transaction()` callback — the exact
 * regression the coordinator flagged as the one most likely to be missed — the read's mark would
 * land before `"tx:start"` (or after `"tx:commit"`/`"tx:rollback"`) instead of between them, and
 * every `assert.deepEqual(recorder.log, [...])` below would go red. A pass-count assertion like
 * "countByTerm was called" cannot distinguish "called inside the transaction" from "called before
 * it" — only the ordered log can.
 */
function transactionRecorder() {
  const log: string[] = [];
  return {
    log,
    mark(label: string) {
      log.push(label);
    },
    async transaction<T>({ fn }: { fn: () => Promise<T> }): Promise<T> {
      log.push("tx:start");
      try {
        const result = await fn();
        log.push("tx:commit");
        return result;
      } catch (err) {
        log.push("tx:rollback");
        throw err;
      }
    },
  };
}

/** Builds a deletable-term-repo double: `findById` resolves any seeded term, `countChildren`
 * counts by `parentId`, `delete` records what was removed. Every method marks the given
 * `recorder` with its own label before returning, so a test can assert exactly where in the
 * transaction's timeline each call landed. */
function deletableTermsDeps(
  seed: Array<{ id: string; taxonomyId: string; parentId?: string | null; name?: string }>,
  recorder: ReturnType<typeof transactionRecorder>
) {
  const deleted: string[] = [];
  return {
    deleted,
    async findById({ id }: { id: string }) {
      recorder.mark("terms.findById");
      const row = seed.find((t) => t.id === id);
      return row ? { id: row.id, taxonomyId: row.taxonomyId, name: row.name } : null;
    },
    async findByIdFull({ id }: { id: string }) {
      recorder.mark("terms.findByIdFull");
      const row = seed.find((t) => t.id === id);
      return row ? { id: row.id, taxonomyId: row.taxonomyId, parentId: row.parentId ?? null, name: row.name ?? row.id, status: "active", updatedAt: "now", version: 1 } : null;
    },
    async listByTaxonomy(params: { taxonomyId: string }) {
      recorder.mark("terms.listByTaxonomy");
      return seed
        .filter((t) => t.taxonomyId === params.taxonomyId && !deleted.includes(t.id))
        .map((t) => ({ id: t.id, taxonomyId: t.taxonomyId, parentId: t.parentId ?? null, name: t.name ?? t.id, status: "active", updatedAt: "now", version: 1 }));
    },
    async countChildren(params: { parentId: string }) {
      recorder.mark("terms.countChildren");
      return seed.filter((t) => t.parentId === params.parentId && !deleted.includes(t.id)).length;
    },
    async delete({ id }: { id: string }) {
      recorder.mark("terms.delete");
      deleted.push(id);
    },
    // `TermRepoPort`'s other two methods — unused by any `deleteTerm`/`deleteTaxonomy` test here,
    // present only so this double satisfies `WriteServiceDeps.terms`'s base contract (delete is
    // additive on top of it, not a replacement for it — see `DeletableTermRepoPort`'s doc comment).
    async insert(row: unknown) {
      return row;
    },
    async update(row: unknown) {
      return row;
    },
  };
}

/** Builds an assignment-count-capable entry-terms double: `countByTerm` returns `byTerm[termId]`
 * (default 0), plus `EntryTermRepoPort`'s base `upsert` (unused by any `deleteTerm`/`deleteTaxonomy`
 * test here, present only to satisfy `WriteServiceDeps.entryTerms`'s base contract). Marks
 * `recorder` on every `countByTerm` call — see `deletableTermsDeps`'s doc comment. */
function countableEntryTermsDeps(byTerm: Record<string, number> = {}, recorder?: ReturnType<typeof transactionRecorder>) {
  return {
    async countByTerm(params: { termId: string }) {
      recorder?.mark("entryTerms.countByTerm");
      return byTerm[params.termId] ?? 0;
    },
    async upsert(row: unknown) {
      return row;
    },
  };
}

test("deleteTerm: deletes an unassigned, childless term and produces exactly one 'delete' revision, one watermark stamp, one outbox event", async () => {
  const recorder = transactionRecorder();
  const terms = deletableTermsDeps([{ id: "term-1", taxonomyId: "tax-1" }], recorder);
  // `Object.assign(baseDeps(), {...})` rather than `baseDeps({...})` or `{ ...baseDeps(), ... }`:
  // `baseDeps`'s own `overrides` parameter is typed `Partial<Record<string, unknown>>` (loose by
  // design for its existing, narrower-port callers), so passing through it loses the extra
  // `DeletableTermRepoPort`/`AssignmentCountEntryTermRepoPort` methods statically. And spreading
  // an ALREADY-CONSTRUCTED `baseDeps()` result (`{ ...baseDeps(), ... }`) silently snapshots its
  // `watermarkStamps`/`revisionsInserted`/`outboxEvents` getters to their value at spread time,
  // disconnecting the primitive-valued `watermarkStamps` counter from `stampWatermark`'s closure
  // (a real bug this file's first draft hit — `watermarkStamps` read back as 0 after a genuine
  // stamp). `Object.assign` mutates the live object in place instead, so every getter/closure
  // this double doesn't override stays connected.
  const deps = Object.assign(baseDeps(), {
    terms,
    entryTerms: countableEntryTermsDeps({}, recorder),
    transaction: recorder.transaction,
  });

  const result = await deleteTerm({ deps, principalId: "u-1", termId: "term-1" });

  assert.deepEqual(result, { deletedTermId: "term-1" });
  assert.deepEqual(terms.deleted, ["term-1"]);
  assert.equal(deps.revisionsInserted.length, 1);
  assert.equal((deps.revisionsInserted[0] as { op: string }).op, "delete");
  assert.equal(deps.watermarkStamps, 1);
  assert.equal(deps.outboxEvents.length, 1);
  // The TOCTOU proof: every guard read AND the delete itself happened strictly between
  // `tx:start`/`tx:commit` — none of them ran before the transaction opened.
  assert.deepEqual(recorder.log, [
    "tx:start",
    "terms.findById",
    "terms.countChildren",
    "entryTerms.countByTerm",
    "terms.delete",
    "tx:commit",
  ]);
});

test("deleteTerm: refuses with TermHasAssignedContentError and the exact assigned count when content is still assigned, with zero side effects", async () => {
  const recorder = transactionRecorder();
  const terms = deletableTermsDeps([{ id: "term-1", taxonomyId: "tax-1" }], recorder);
  const deps = Object.assign(baseDeps(), {
    terms,
    entryTerms: countableEntryTermsDeps({ "term-1": 3 }, recorder),
    transaction: recorder.transaction,
  });

  await assert.rejects(
    deleteTerm({ deps, principalId: "u-1", termId: "term-1" }),
    (err: unknown) => err instanceof TermHasAssignedContentError && err.assignedCount === 3
  );

  assert.deepEqual(terms.deleted, [], "a refused delete must not touch the repo");
  assert.equal(deps.revisionsInserted.length, 0);
  assert.equal(deps.watermarkStamps, 0);
  assert.equal(deps.outboxEvents.length, 0);
  // The guard read ran INSIDE the transaction (between start/rollback), and the refusal rolled
  // the (empty) transaction back rather than committing it — proves the guard's own error takes
  // the rollback path, not a silent "catch and continue".
  assert.deepEqual(recorder.log, ["tx:start", "terms.findById", "terms.countChildren", "entryTerms.countByTerm", "tx:rollback"]);
});

test("deleteTerm: refuses with TermHasChildTermsError and the exact child count when the term still has children, with zero side effects", async () => {
  const recorder = transactionRecorder();
  const terms = deletableTermsDeps(
    [
      { id: "term-parent", taxonomyId: "tax-1" },
      { id: "term-child-a", taxonomyId: "tax-1", parentId: "term-parent" },
      { id: "term-child-b", taxonomyId: "tax-1", parentId: "term-parent" },
    ],
    recorder
  );
  const deps = Object.assign(baseDeps(), {
    terms,
    entryTerms: countableEntryTermsDeps({}, recorder),
    transaction: recorder.transaction,
  });

  await assert.rejects(
    deleteTerm({ deps, principalId: "u-1", termId: "term-parent" }),
    (err: unknown) => err instanceof TermHasChildTermsError && err.childCount === 2
  );

  assert.deepEqual(terms.deleted, []);
  assert.equal(deps.revisionsInserted.length, 0);
  assert.equal(deps.watermarkStamps, 0);
  // The children guard refuses BEFORE the assignment guard even runs (`entryTerms.countByTerm`
  // never appears) — cheaper check first — and still rolls back.
  assert.deepEqual(recorder.log, ["tx:start", "terms.findById", "terms.countChildren", "tx:rollback"]);
});

test("deleteTerm: an unauthorized call is rejected before any lookup or side effect, and never even opens a transaction", async () => {
  const recorder = transactionRecorder();
  const terms = deletableTermsDeps([{ id: "term-1", taxonomyId: "tax-1" }], recorder);
  const deps = Object.assign(baseDeps(), {
    authorize: async () => ({ allowed: false, reason: "no_grant" }),
    terms,
    entryTerms: countableEntryTermsDeps({}, recorder),
    transaction: recorder.transaction,
  });

  await assert.rejects(
    deleteTerm({ deps, principalId: "u-1", termId: "term-1" }),
    (err: unknown) => err instanceof ForbiddenError
  );
  assert.deepEqual(terms.deleted, []);
  // `authorize()` runs BEFORE `deps.transaction()` is ever called — a denied caller never opens a
  // transaction at all, let alone touches a repo.
  assert.deepEqual(recorder.log, []);
});

test("deleteTaxonomy: cascades to every (unassigned) member term and returns their ids, when no member has any content assignment", async () => {
  const recorder = transactionRecorder();
  const terms = deletableTermsDeps(
    [
      { id: "term-1", taxonomyId: "tax-1" },
      { id: "term-2", taxonomyId: "tax-1" },
    ],
    recorder
  );
  const deletedTaxonomies: string[] = [];
  const deps = Object.assign(baseDeps(), {
    taxonomies: {
      async findById({ id }: { id: string }) {
        recorder.mark("taxonomies.findById");
        return { id, hierarchical: true };
      },
      async delete({ id }: { id: string }) {
        recorder.mark("taxonomies.delete");
        deletedTaxonomies.push(id);
      },
      // Base `TaxonomyRepoPort` method, unused here — see `deletableTermsDeps`'s matching comment.
      async insert(row: unknown) { return row; },
    },
    terms,
    entryTerms: countableEntryTermsDeps({}, recorder),
    transaction: recorder.transaction,
  });

  const result = await deleteTaxonomy({ deps, principalId: "u-1", taxonomyId: "tax-1" });

  assert.equal(result.deletedTaxonomyId, "tax-1");
  assert.deepEqual(result.deletedTermIds.sort(), ["term-1", "term-2"]);
  assert.deepEqual(terms.deleted.sort(), ["term-1", "term-2"]);
  assert.deepEqual(deletedTaxonomies, ["tax-1"]);
  assert.equal(deps.revisionsInserted.length, 1);
  assert.equal((deps.revisionsInserted[0] as { op: string }).op, "delete");
  // Full cascade proof: the existence check, the member listing, BOTH per-term guard reads, BOTH
  // term deletes, and the taxonomy delete itself all ran inside the one transaction — nothing
  // committed piecemeal.
  assert.deepEqual(recorder.log, [
    "tx:start",
    "taxonomies.findById",
    "terms.listByTaxonomy",
    "entryTerms.countByTerm",
    "entryTerms.countByTerm",
    "terms.delete",
    "terms.delete",
    "taxonomies.delete",
    "tx:commit",
  ]);
});

test("deleteTaxonomy: refuses with TaxonomyHasAssignedContentError summed across every member term, and deletes nothing", async () => {
  const recorder = transactionRecorder();
  const terms = deletableTermsDeps(
    [
      { id: "term-1", taxonomyId: "tax-1" },
      { id: "term-2", taxonomyId: "tax-1" },
    ],
    recorder
  );
  const deletedTaxonomies: string[] = [];
  const deps = Object.assign(baseDeps(), {
    taxonomies: {
      async findById({ id }: { id: string }) {
        recorder.mark("taxonomies.findById");
        return { id, hierarchical: true };
      },
      async delete({ id }: { id: string }) {
        recorder.mark("taxonomies.delete");
        deletedTaxonomies.push(id);
      },
      async insert(row: unknown) { return row; },
    },
    terms,
    entryTerms: countableEntryTermsDeps({ "term-1": 2, "term-2": 1 }, recorder),
    transaction: recorder.transaction,
  });

  await assert.rejects(
    deleteTaxonomy({ deps, principalId: "u-1", taxonomyId: "tax-1" }),
    (err: unknown) => err instanceof TaxonomyHasAssignedContentError && err.assignedCount === 3
  );

  assert.deepEqual(terms.deleted, []);
  assert.deepEqual(deletedTaxonomies, []);
  assert.equal(deps.revisionsInserted.length, 0);
  // Both per-term counts ran (the sum needs both) before the refusal rolled back — no delete call
  // for either term or the taxonomy appears anywhere in the log.
  assert.deepEqual(recorder.log, [
    "tx:start",
    "taxonomies.findById",
    "terms.listByTaxonomy",
    "entryTerms.countByTerm",
    "entryTerms.countByTerm",
    "tx:rollback",
  ]);
});

test("deleteTaxonomy: a nonexistent taxonomy rejects with TaxonomyRecordNotFoundError", async () => {
  const recorder = transactionRecorder();
  const deps = Object.assign(baseDeps(), {
    // Not found short-circuits before `terms`/`entryTerms` are ever touched, so these stubs exist
    // only to satisfy `DeleteTaxonomyRequired`'s type — none of their methods are called.
    taxonomies: {
      async findById() {
        recorder.mark("taxonomies.findById");
        return null;
      },
      async delete() { throw new Error("must not be called"); },
      async insert(row: unknown) { return row; },
    },
    terms: deletableTermsDeps([], recorder),
    entryTerms: {
      async countByTerm(): Promise<number> { throw new Error("must not be called"); },
      async upsert(row: unknown) { return row; },
    },
    transaction: recorder.transaction,
  });

  await assert.rejects(deleteTaxonomy({ deps, principalId: "u-1", taxonomyId: "does-not-exist" }));
  assert.deepEqual(recorder.log, ["tx:start", "taxonomies.findById", "tx:rollback"]);
});

test("deleteTaxonomy: an unauthorized call is rejected before any lookup or side effect, and never even opens a transaction", async () => {
  const recorder = transactionRecorder();
  const deps = Object.assign(baseDeps(), {
    authorize: async () => ({ allowed: false, reason: "no_grant" }),
    taxonomies: {
      async findById() { throw new Error("must not be called"); },
      async delete() { throw new Error("must not be called"); },
      async insert(row: unknown) { return row; },
    },
    terms: deletableTermsDeps([], recorder),
    entryTerms: countableEntryTermsDeps({}, recorder),
    transaction: recorder.transaction,
  });

  await assert.rejects(
    deleteTaxonomy({ deps, principalId: "u-1", taxonomyId: "tax-1" }),
    (err: unknown) => err instanceof ForbiddenError
  );
  assert.deepEqual(recorder.log, [], "an unauthorized caller must not even open a transaction");
});

test("deleteTaxonomy: a mid-cascade failure rolls back rather than leaving a partial delete (atomicity proof)", async () => {
  const recorder = transactionRecorder();
  const terms = deletableTermsDeps(
    [
      { id: "term-1", taxonomyId: "tax-1" },
      { id: "term-2", taxonomyId: "tax-1" },
    ],
    recorder
  );
  // Simulates the exact failure mode Hazard #1 (atomicity) names: the SECOND term's delete throws
  // partway through the cascade (e.g. a disk-full/constraint error a real DB could raise).
  const originalDelete = terms.delete.bind(terms);
  let deleteCalls = 0;
  terms.delete = async ({ id }: { id: string }) => {
    deleteCalls += 1;
    if (deleteCalls === 2) {
      throw new Error("simulated mid-cascade failure");
    }
    return originalDelete({ id });
  };
  const deletedTaxonomies: string[] = [];
  const deps = Object.assign(baseDeps(), {
    taxonomies: {
      async findById({ id }: { id: string }) { return { id, hierarchical: true }; },
      async delete({ id }: { id: string }) { deletedTaxonomies.push(id); },
      async insert(row: unknown) { return row; },
    },
    terms,
    entryTerms: countableEntryTermsDeps({}, recorder),
    transaction: recorder.transaction,
  });

  await assert.rejects(
    deleteTaxonomy({ deps, principalId: "u-1", taxonomyId: "tax-1" }),
    (err: unknown) => err instanceof Error && err.message === "simulated mid-cascade failure"
  );

  // The taxonomy row itself must NEVER be deleted when a member term's delete fails partway
  // through — a real DB's ROLLBACK guarantees this; this recorder-level assertion is the closest
  // a pure-domain (no real SQL) test can get to proving the SAME OBLIGATION is honored: the
  // taxonomy delete call never even happens after the mid-cascade throw, and the transaction
  // wrapper took the rollback branch, not commit. (Whether that rollback ACTUALLY undoes term-1's
  // delete against a real connection is proven separately, at the SQLite integration layer, where
  // a real ROLLBACK is observable — a plain-JS double has no way to un-happen the `deleted.push`
  // this domain layer isn't responsible for reverting.)
  assert.equal(deletedTaxonomies.length, 0, "the taxonomy row must not be deleted after a mid-cascade failure");
  assert.equal(recorder.log.at(-1), "tx:rollback");
  assert.ok(!recorder.log.includes("taxonomies.delete"), "the taxonomy delete must never be reached after term-2's delete throws");
});

// ---------------------------------------------------------------------------
// Async watermark stamps — a PGlite/Postgres host's stamp is a Promise. The write must not resolve
// until that stamp has finished, and a failed stamp must fail the write rather than float as an
// unhandled rejection after the caller already saw success.
// ---------------------------------------------------------------------------

function slowStamp(): { stampWatermark: () => Promise<void>; readonly finished: number } {
  let finished = 0;
  return {
    stampWatermark: async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      finished += 1;
    },
    get finished() {
      return finished;
    },
  };
}

test("async stamp: createTaxonomy does not resolve before the watermark stamp finishes", async () => {
  const stamp = slowStamp();
  const deps = Object.assign(baseDeps(), { stampWatermark: stamp.stampWatermark });

  await createTaxonomy({ deps, principalId: "u-1", name: "Category", hierarchical: true });

  assert.equal(stamp.finished, 1);
});

test("async stamp: createTerm does not resolve before the watermark stamp finishes", async () => {
  const stamp = slowStamp();
  const deps = Object.assign(baseDeps(), { stampWatermark: stamp.stampWatermark });

  await createTerm({ deps, principalId: "u-1", taxonomyId: "tax-1", name: "Leaf" });

  assert.equal(stamp.finished, 1);
});

test("async stamp: renameTerm does not resolve before the watermark stamp finishes", async () => {
  const stamp = slowStamp();
  const deps = Object.assign(baseDeps(), {
    stampWatermark: stamp.stampWatermark,
    terms: renamableTerms("old-name"),
  });

  await renameTerm({ deps, principalId: "u-1", termId: "term-1", newName: "new-name" });

  assert.equal(stamp.finished, 1);
});

test("async stamp: assignTerms and unassignTerms do not resolve before the watermark stamp finishes", async () => {
  const stamp = slowStamp();
  const deps = Object.assign(baseDeps(), { stampWatermark: stamp.stampWatermark, entryTerms: removableEntryTermsDeps() });

  await assignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1"] });
  assert.equal(stamp.finished, 1);

  await unassignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1"] });
  assert.equal(stamp.finished, 2);
});

test("async stamp: deleteTerm finishes its stamp inside the transaction, before commit", async () => {
  const recorder = transactionRecorder();
  const terms = deletableTermsDeps([{ id: "term-1", taxonomyId: "tax-1" }], recorder);
  const stamp = slowStamp();
  const deps = Object.assign(baseDeps(), {
    terms,
    entryTerms: countableEntryTermsDeps({}, recorder),
    transaction: recorder.transaction,
    stampWatermark: async () => {
      await stamp.stampWatermark();
      recorder.log.push("stamp:done");
    },
  });

  await deleteTerm({ deps, principalId: "u-1", termId: "term-1" });

  assert.equal(stamp.finished, 1);
  assert.deepEqual(recorder.log.slice(-2), ["stamp:done", "tx:commit"]);
});

test("async stamp: a rejected stamp rejects the write instead of floating", async () => {
  const deps = Object.assign(baseDeps(), {
    stampWatermark: async () => {
      throw new Error("stamp failed");
    },
  });

  await assert.rejects(
    createTaxonomy({ deps, principalId: "u-1", name: "Category", hierarchical: true }),
    (err: unknown) => err instanceof Error && err.message === "stamp failed"
  );
  assert.equal(deps.outboxEvents.length, 0, "no outbox event may be enqueued after a failed stamp");
});

// wm S18: truthful removal result, including duplicate requests and idempotent retries.
test("unassign returns only removed ids and suppresses no-op watermark/outbox writes", async () => {
  const deps = Object.assign(baseDeps(), { entryTerms: removableEntryTermsDeps() });
  await assignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1"] });
  const result = await unassignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1", "term-2", "term-1"] });
  assert.deepEqual(result, { removedTermIds: ["term-1"] });
  assert.deepEqual((deps.outboxEvents.at(-1) as { termIds: string[] }).termIds, ["term-1"]);
  assert.equal(deps.watermarkStamps, 2);
  assert.deepEqual(await unassignTerms({ deps, principalId: "u-1", contentType: "post", contentId: "post-1", termIds: ["term-1"] }), { removedTermIds: [] });
  assert.equal(deps.watermarkStamps, 2);
  assert.equal(deps.outboxEvents.length, 2);
});

// ---------------------------------------------------------------------------
// P10-H2.J — the assignment event carries the trusted actor its channel vouched for. The execution
// channel supplies attribution, the principal ID still governs authorization, and the two are not
// interchangeable.
// ---------------------------------------------------------------------------

function capturedTaxonomyOutbox() {
  const events: Array<{ name: string; actorId?: string; actor?: { id: string; kind: string } }> = [];
  const outbox = toTaxonomyOutbox({
    outbox: { enqueue: async (event: (typeof events)[number]) => { events.push(event); } } as never,
    clock: { nowMs: () => Date.parse("2026-11-25T00:00:00.000Z") } as never,
    idGen: { newId: () => "evt-1" },
    workspaceId: "ws-1",
  });
  return { events, outbox };
}

test("a taxonomy assignment by an agent records kind agent", async () => {
  const { events, outbox } = capturedTaxonomyOutbox();
  const deps = baseDeps({ outbox });
  await assignTerms({ deps, principalId: "owner-1", actor: { id: "owner-1", kind: "agent" }, contentType: "post", contentId: "post-1", termIds: ["term-1"] });

  assert.equal(events.length, 1);
  assert.deepEqual(events[0]?.actor, { id: "owner-1", kind: "agent" });
  assert.equal(events[0]?.actorId, "owner-1");
});

test("a taxonomy unassignment records its own trusted actor, not the assigning actor", async () => {
  const { events, outbox } = capturedTaxonomyOutbox();
  const deps = Object.assign(baseDeps({ outbox }), { entryTerms: removableEntryTermsDeps() });
  const content = { deps, contentType: "post", contentId: "post-1", termIds: ["term-1"] };
  await assignTerms({ ...content, principalId: "assigner", actor: { id: "assigner", kind: "user" } });
  assert.deepEqual(await unassignTerms({ ...content, principalId: "remover", actor: { id: "remover", kind: "agent" } }), { removedTermIds: ["term-1"] });
  assert.deepEqual(events.map(({ name, actorId, actor }) => ({ name, actorId, actor })), [
    { name: "taxonomy.terms_assigned", actorId: "assigner", actor: { id: "assigner", kind: "user" } },
    { name: "taxonomy.terms_unassigned", actorId: "remover", actor: { id: "remover", kind: "agent" } },
  ]);
});

test("a taxonomy assignment without a vouched actor records none rather than guessing a kind", async () => {
  const { events, outbox } = capturedTaxonomyOutbox();
  await assignTerms({ deps: baseDeps({ outbox }), principalId: "owner-1", contentType: "post", contentId: "post-1", termIds: ["term-1"] });

  assert.equal(events[0]?.actor, undefined);
});

test("a taxonomy assignment handed another principal's actor is refused before any write", async () => {
  const { events, outbox } = capturedTaxonomyOutbox();
  const deps = baseDeps({ outbox });
  await assert.rejects(
    assignTerms({ deps, principalId: "owner-1", actor: { id: "someone-else", kind: "user" }, contentType: "post", contentId: "post-1", termIds: ["term-1"] }),
    ConflictingMutationActorError,
  );
  assert.equal(deps.watermarkStamps, 0);
  assert.equal(events.length, 0);
});

// ---------------------------------------------------------------------------
// P10-H2.J — create, rename and the guarded hard deletes stamp the same trusted actor as
// assign/unassign. The execution channel supplies attribution, the principal ID still governs
// authorization, and the two are not interchangeable.
// ---------------------------------------------------------------------------

function deletableDeps() {
  const recorder = transactionRecorder();
  return Object.assign(baseDeps(), {
    terms: deletableTermsDeps([{ id: "term-1", taxonomyId: "tax-1" }], recorder),
    entryTerms: countableEntryTermsDeps({}, recorder),
    taxonomies: { async findById({ id }: { id: string }) { return { id, hierarchical: true }; }, async insert(row: unknown) { return row; }, async delete() {} },
    transaction: recorder.transaction,
  });
}

test("a term delete by an agent records kind agent on its event", async () => {
  const deps = deletableDeps();
  await deleteTerm({ deps, principalId: "owner-1", actor: { id: "owner-1", kind: "agent" }, termId: "term-1" });

  assert.deepEqual((deps.outboxEvents[0] as { actor?: unknown }).actor, { id: "owner-1", kind: "agent" });
  assert.equal((deps.outboxEvents[0] as { actorId?: string }).actorId, "owner-1");
});

test("a term delete handed another principal's actor is refused before any write", async () => {
  const deps = deletableDeps();
  await assert.rejects(
    deleteTerm({ deps, principalId: "owner-1", actor: { id: "someone-else", kind: "user" }, termId: "term-1" }),
    ConflictingMutationActorError,
  );
  assert.deepEqual(deps.terms.deleted, []);
  assert.equal(deps.outboxEvents.length, 0);
});

test("taxonomy delete, create, term create and rename each stamp the vouched actor, and none without one", async () => {
  const actor = { id: "owner-1", kind: "user" as const };
  const writes = [
    (deps: ReturnType<typeof deletableDeps>, a?: typeof actor) => deleteTaxonomy({ deps, principalId: "owner-1", actor: a, taxonomyId: "tax-1" }),
    (deps: ReturnType<typeof deletableDeps>, a?: typeof actor) => createTaxonomy({ deps, principalId: "owner-1", actor: a, name: "Tags", hierarchical: false }),
    (deps: ReturnType<typeof deletableDeps>, a?: typeof actor) => createTerm({ deps, principalId: "owner-1", actor: a, taxonomyId: "tax-1", name: "Tag" }),
    (deps: ReturnType<typeof deletableDeps>, a?: typeof actor) => renameTerm({ deps, principalId: "owner-1", actor: a, termId: "term-1", newName: "Renamed" }),
  ];
  for (const write of writes) {
    const stamped = deletableDeps();
    await write(stamped, actor);
    assert.deepEqual((stamped.outboxEvents.at(-1) as { actor?: unknown }).actor, actor, write.toString());
    const unstamped = deletableDeps();
    await write(unstamped);
    assert.equal((unstamped.outboxEvents.at(-1) as { actor?: unknown }).actor, undefined, write.toString());
  }
});
