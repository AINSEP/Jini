import type { EntryRecord, EntryStatus } from "../types.js";

/** Public entry read contracts and vocabulary; no repositories or registration wiring. */

/** Every collection-list presentation the host theme's entry-list renderer renders. `accordion` (an FAQ
 *  disclosure list) and `carousel` (a scroll-snap track of cards) were added for AW-7's zero-code
 *  Testimonials + FAQ plugin (2026-10-04). */
export const COLLECTION_LIST_LAYOUTS = ["cards", "list", "accordion", "carousel"] as const;
export type CollectionListLayout = (typeof COLLECTION_LIST_LAYOUTS)[number];

/** Whether `required.value` names a {@link COLLECTION_LIST_LAYOUTS} member. The predicate narrows
 *  the passed object (a destructured parameter cannot carry a type predicate), so a caller that
 *  needs the narrowed layout holds the object in a variable and reads `.value` from it.
 *  @complexity O(1) */
export function isCollectionListLayout(required: { value: unknown }, _optional = {}): required is { value: CollectionListLayout } {
  return (COLLECTION_LIST_LAYOUTS as readonly unknown[]).includes(required.value);
}

/** The only structured-data block a collection list can opt into: schema.org `FAQPage`. */
export const COLLECTION_LIST_FAQ_PAGE = "faq-page";
export type CollectionListStructuredData = typeof COLLECTION_LIST_FAQ_PAGE;

/** One equality filter clause: `field` is validated against the content type's declared fields,
 * `value` is always one of the three scalar JS types (never an object/array/null — see
 * {@link parseCollectionListConfig}'s "non-scalar where value" rejection). */
export interface CollectionWhereClause {
  readonly field: string;
  readonly value: string | number | boolean;
}

/** `"published"`/`"updated"`/`"title"` are the three built-in sortable attributes every entry
 * has regardless of content type; `{ field }` names an arbitrary declared field on the content
 * type instead. */
export type CollectionSortBy = "published" | "updated" | "title" | { readonly field: string };

/** The bounded, already-validated query a route/render layer can run directly — never built from
 * unfiltered/unknown input (every field name in it was checked against the content type first). */
export interface CollectionListQuery {
  readonly type: string;
  readonly where: readonly CollectionWhereClause[];
  readonly sort: { readonly by: CollectionSortBy; readonly dir: "asc" | "desc" };
  readonly limit: number;
  /** Rows to skip first (a see-more batch's source cursor); absent ⇒ 0. */
  readonly offset?: number;
}

/**
 * C2 (plan lines 149-167): the read port a route/render layer calls with an already-parsed,
 * already-validated {@link CollectionListQuery} (never raw config) to fetch the matching published
 * entries. One method, not `EntryListPort`'s general-purpose shape, because a collection-list
 * query has its own bounded semantics (`where`, arbitrary-field `sort`, a mandatory `limit`) that
 * `EntryListPort.listByWorkspace` does not express.
 */
export interface EntryDisplayListPort {
  /** @returns published, non-trashed entries of `query.type` matching every `query.where` clause,
   * ordered by `query.sort`, bounded to `query.limit`. Never more than `query.limit` rows. */
  listPublishedForDisplay(params: {
    readonly workspaceId: string;
    readonly query: CollectionListQuery;
  }): Promise<EntryRecord[]>;
}

/** Exclusion is applied before `limit` so system rows cannot crowd out visible entries. */
export interface EntryListExcludingTypesPort {
  listByWorkspaceExcludingTypes(required: {
    readonly workspaceId: string; readonly excludeTypes: readonly string[]; readonly status?: EntryStatus;
    readonly orderBy?: "updatedAt"; readonly orderDirection?: "asc" | "desc"; readonly limit?: number;
  }): Promise<EntryRecord[]>;
}
