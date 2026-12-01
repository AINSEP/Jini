import { SUBMISSIONS_MIN_LIMIT, SUBMISSIONS_MAX_LIMIT, SUBMISSIONS_DEFAULT_LIMIT } from "../../../forms/delivery-status-limits.js";
import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { formsFieldValidationAnswer } from "./write-error.js";

import type { FormSubmissionRepoPort } from "../../../forms/index.js";
import { toAdminFormSubmissionListResponse } from "../../http/forms.js";
import { resolveFormDefinitionByIdOrSlug, type ResolveFormDefinitionDeps } from "./resolve-definition.js";
import { authorizeForms, rejectFormDefinitionNotFound, routeParam, type FormsRoutePrincipal } from "./shared.js";

/** The deps this route reads. */
interface FormsListSubmissionsRouteDeps extends ResolveFormDefinitionDeps {
  formSubmissionRepo: Pick<FormSubmissionRepoPort, "listByDefinition">;
}

/** The `:formId` param plus the raw `?limit=`/`?cursor=` values, validated only after the
 *  authorization and definition lookup (the hand-written route's precedence). */
interface FormsListSubmissionsInput { formId: string; limit: unknown; cursor: unknown }

/**
 * Parses and validates `?limit=`/`?cursor=` in one place — `limit` must be an integer in
 * `[SUBMISSIONS_MIN_LIMIT, SUBMISSIONS_MAX_LIMIT]`, defaulting to `SUBMISSIONS_DEFAULT_LIMIT` when omitted; `cursor`, if present, must
 * be a string.
 *
 * @complexity O(1).
 */
function parseSubmissionsQuery(query: { limit: unknown; cursor: unknown }): { limit: number; cursor: string | undefined } {
  const rawLimit = query.limit !== undefined ? Number(query.limit) : SUBMISSIONS_DEFAULT_LIMIT;
  if (!Number.isInteger(rawLimit) || rawLimit < SUBMISSIONS_MIN_LIMIT || rawLimit > SUBMISSIONS_MAX_LIMIT) {
    throw new RouteRefusalError(formsFieldValidationAnswer({
      error: `limit must be an integer between ${SUBMISSIONS_MIN_LIMIT} and ${SUBMISSIONS_MAX_LIMIT}`,
      fieldErrors: [{ field: "limit", reason: `must be ${SUBMISSIONS_MIN_LIMIT}-${SUBMISSIONS_MAX_LIMIT}` }],
    }));
  }
  if (query.cursor !== undefined && typeof query.cursor !== "string") {
    throw new RouteRefusalError(formsFieldValidationAnswer({ error: "cursor must be a string", fieldErrors: [{ field: "cursor", reason: "must be a string" }] }));
  }
  return { limit: rawLimit, cursor: query.cursor as string | undefined };
}

/** GET submissions for a form definition, newest-first (`FORMS_LIST_SUBMISSIONS`, REQ-13). */
export const formsListSubmissionsRoute = defineJsonRoute<FormsListSubmissionsInput, ReturnType<typeof toAdminFormSubmissionListResponse>, FormsListSubmissionsRouteDeps, FormsRoutePrincipal>({
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/forms/:formId/submissions",
  parse: (raw) => ok({ value: { formId: routeParam({ params: raw.params, name: "formId" }), limit: raw.query.limit, cursor: raw.query.cursor } }),
  handle: async ({ input, deps, authorize }) => {
    const { formId } = input;
    await authorizeForms({ authorize, permission: "admin.forms.submissions.read", entityType: "form_submission" });

    // Slug first, id second — the Submissions tab URL is /admin/forms/:slug, and
    // the admin form editor passes that same route param straight through as `formId` here (see
    // `resolve-definition.ts`), same as the sibling GET-by-id route already does.
    const definition = await resolveFormDefinitionByIdOrSlug({ deps, formId });
    if (!definition) rejectFormDefinitionNotFound({ formId });

    const parsedQuery = parseSubmissionsQuery(input);
    const page = await deps.formSubmissionRepo.listByDefinition({
      workspaceId: deps.workspaceId,
      formDefinitionId: definition.id,
      limit: parsedQuery.limit,
    }, parsedQuery.cursor === undefined ? {} : { cursor: parsedQuery.cursor });
    return ok({ value: toAdminFormSubmissionListResponse(page) });
  },
});
