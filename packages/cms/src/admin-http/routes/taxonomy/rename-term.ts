import type { TransactionalRepoPort } from "@jini-ai/core/contracts/events";
import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";

import { InvalidTermSlugError, TermSlugConflictError, renameTerm, TermRecordNotFoundError, type ImportableTermRepoPort, type TaxonomyRepoPort, type Term } from "../../../taxonomy/index.js";
import {
  FORBIDDEN_REFUSAL,
  postContentTargets,
  rejectTaxonomyError,
  taxonomyPrincipal,
  taxonomyWriteServiceDeps,
  type TaxonomyRoutePrincipal,
  type TaxonomyWriteRouteDeps,
} from "./shared.js";

/** The deps this route reads: the write deps, with a taxonomy repo that also opens the shared
 *  transaction the rename runs in. */
interface TaxonomyRenameTermRouteDeps extends TaxonomyWriteRouteDeps {
  taxonomyRepo: TaxonomyRepoPort & TransactionalRepoPort;
  /** The rename reads the whole term row (`findByIdFull`), so parent and status survive it. */
  termRepo: TaxonomyWriteRouteDeps["termRepo"] & ImportableTermRepoPort;
}

/** The term to rename and its new name. */
interface TaxonomyRenameTermInput { termId: string; newName: string; slug?: string }

/**
 * @file design-spec.md §2.3/§2.8 — `PUT /api/admin/v1/taxonomy/terms/:id` (renames a term,
 * AC-15/AC-19/AC-25). Gated by `admin.taxonomy.manage`.
 */
export const taxonomyRenameTermRoute = defineJsonRoute<TaxonomyRenameTermInput, { term: Term }, TaxonomyRenameTermRouteDeps, TaxonomyRoutePrincipal>({
  method: "put",
  path: "/api/admin/v1/taxonomy/terms/:id",
  parse: (raw) => {
    const { newName, slug } = (raw.body ?? {}) as Record<string, unknown>;
    if (typeof newName !== "string") rejectRoute({ status: 400, error: "'newName' (string) is required", code: "VALIDATION_ERROR" });
    if (slug !== undefined && typeof slug !== "string") rejectRoute({ status: 400, error: "Expected a string slug", code: "INVALID_TERM_SLUG" });
    return ok({ value: { termId: String(raw.params.id), newName, ...(slug === undefined ? {} : { slug }) } });
  },
  handle: async ({ input, deps, context }) => {
    const principal = taxonomyPrincipal({ context });
    try {
      const term = await renameTerm({
        deps: {
          ...taxonomyWriteServiceDeps({ deps, contentTargets: postContentTargets({ deps }) }),
          terms: deps.termRepo,
          transaction: (required) => deps.taxonomyRepo.transaction(required),
        },
        principalId: principal.id,
        actor: deps.mutationActor?.({ principalId: principal.id }),
        termId: input.termId,
        newName: input.newName,
        ...(input.slug === undefined ? {} : { slug: input.slug }),
      });
      return ok({ value: { term } });
    } catch (err) {
      return rejectTaxonomyError({ err, outwardErrorMessage: deps.outwardErrorMessage, refusals: [FORBIDDEN_REFUSAL,
        { classes: [InvalidTermSlugError], status: 400, code: "INVALID_TERM_SLUG" },
        { classes: [TermSlugConflictError], status: 409, code: "TERM_SLUG_CONFLICT" },
        { classes: [TermRecordNotFoundError], status: 404, code: "TERM_NOT_FOUND" }] });
    }
  },
});
