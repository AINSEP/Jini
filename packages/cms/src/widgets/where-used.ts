/**
 * @file REQ-34's "where used" projection for widgets — the model-facing shape every caller that
 * surfaces reference data renders (the widget-editor banner, the purge-blocked 409 body, the
 * `widgets.diagnose` AI tool), so no consumer has to special-case where the data came from.
 *
 * Architectural role:
 * This is a response SHAPER, not transport. It maps `entry_refs` rows — this domain's own
 * reference-integrity index (`core/entry-refs`) — onto the disclosure vocabulary widgets speaks
 * (`region` | `embed` | `field`). It touches no `Response`, no status code, and no error mapping; those stay
 * in the HTTP layer.
 *
 * Why it lives here rather than under the HTTP admin layer, where it used to:
 * it was the single import edge that made `widgets` depend on the composition root, and `server/`
 * transitively reaches the whole tree — that one edge inflated this domain's transitive closure
 * from 47 files / 7 modules to 162 files / 31 modules, which is the entire reason widgets looked
 * unextractable. A host importing a domain's projection is the correct direction; a domain
 * importing its host's transport module is not. Same misplacement species as
 * `core/rate-limit/rate-limit.ts` and `features/plugin-runtime/admin-response.ts`, both already
 * relocated. the host app's `src/server/inbound/public-http/http/site/page-head.ts` is the same species but NOT relocated — its own doc
 * comment records a deliberate decision that the render layer, not `seo`, owns this seam,
 * which the 2026-08-02 module-graph analysis's "page-head.ts -> seo/" suggestion did not account
 * for; that one needs an architecture decision, not a mechanical move (2026-08-12 Refactor pass).
 * The HTTP layer re-exports this symbol so its own consumers keep their existing import site.
 */
import type { EntryRefRow } from "./ports.js";

/** What a referencing entry, post or page is called, for a caller that wants more than its id. */
export interface WhereUsedSource {
  title: string;
  /** A post's or page's kind, otherwise the entry's content type. */
  entryKind: string;
  slug: string;
}

/** One disclosed reference: which widgets-level location holds it, and where inside that source. */
export interface WhereUsedReference extends Partial<WhereUsedSource> {
  kind: "region" | "embed" | "field";
  sourceEntryId: string;
  fieldPath: string;
}

/** REQ-34's where-used disclosure shape. */
export interface WhereUsedResponse {
  count: number;
  references: WhereUsedReference[];
}

const WHERE_USED_KINDS: Record<EntryRefRow["sourceKind"], WhereUsedReference["kind"]> = {
  "widget-area-placement": "region",
  "widget-embed": "embed",
  "page-html-embed": "embed",
  "config-field": "field",
};

export function toWhereUsedResponse(
  { refs }: { refs: readonly EntryRefRow[] },
  { sources }: { sources?: ReadonlyMap<string, WhereUsedSource> } = {},
): WhereUsedResponse {
  return {
    count: refs.length,
    references: refs.map((ref) => ({
      kind: WHERE_USED_KINDS[ref.sourceKind],
      sourceEntryId: ref.sourceEntryId,
      fieldPath: ref.fieldPath,
      ...sources?.get(ref.sourceEntryId),
    })),
  };
}

/** The reads {@link loadWhereUsedSources} needs. Without `postRepo`, posts and pages stay unnamed. */
export interface WhereUsedSourceDeps {
  entryRepo: { findById(required: { workspaceId: string; id: string }): Promise<{ type: string; title: string; slug: string } | null> };
  postRepo?: { findById(required: { workspaceId: string; id: string }): Promise<{ kind: string; title: string; slug: string } | null> } | undefined;
}

async function findWhereUsedSource({ deps, workspaceId, id }: { deps: WhereUsedSourceDeps; workspaceId: string; id: string }): Promise<WhereUsedSource | null> {
  const entry = await deps.entryRepo.findById({ workspaceId, id });
  if (entry) return { title: entry.title, entryKind: entry.type, slug: entry.slug };
  const post = await deps.postRepo?.findById({ workspaceId, id });
  return post ? { title: post.title, entryKind: post.kind, slug: post.slug } : null;
}

/** Names each distinct source behind `refs`; a source that no longer exists is left out. */
export async function loadWhereUsedSources(
  { refs, workspaceId, deps }: { refs: readonly EntryRefRow[]; workspaceId: string; deps: WhereUsedSourceDeps },
): Promise<Map<string, WhereUsedSource>> {
  const sources = new Map<string, WhereUsedSource>();
  for (const id of new Set(refs.map((ref) => ref.sourceEntryId))) {
    const source = await findWhereUsedSource({ deps, workspaceId, id });
    if (source) sources.set(id, source);
  }
  return sources;
}
