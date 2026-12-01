import type { FormDeliveryStatusPort } from "@jini-ai/core/contracts/headless/form-delivery-status";
import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";

import { findSubmissionScopedToDefinition } from "../../../forms/submission-lookup.js";
import type { FormSubmissionRepoPort } from "../../../forms/index.js";
import { toAdminFormSubmissionResponse } from "../../http/forms.js";
import { resolveFormDefinitionByIdOrSlug, type ResolveFormDefinitionDeps } from "./resolve-definition.js";
import { authorizeForms, rejectFormDefinitionNotFound, rejectFormSubmissionNotFound, routeParam, type FormsRoutePrincipal } from "./shared.js";

/** The deps this route reads. */
interface FormsGetSubmissionRouteDeps extends ResolveFormDefinitionDeps {
  formSubmissionRepo: Pick<FormSubmissionRepoPort, "findById">;
  formDeliveryStatus?: Pick<FormDeliveryStatusPort, "notificationSummary"> | undefined;
}

/** The `:formId` (slug or id) and `:submissionId` params. */
export interface FormsSubmissionInput { formId: string; submissionId: string }

type SubmissionResponse = ReturnType<typeof toAdminFormSubmissionResponse>;

/** GET one submission's full field values (`FORMS_GET_SUBMISSION`, REQ-13). */
export const formsGetSubmissionRoute = defineJsonRoute<FormsSubmissionInput, SubmissionResponse, FormsGetSubmissionRouteDeps, FormsRoutePrincipal>({
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/forms/:formId/submissions/:submissionId",
  parse: (raw) => ok({ value: { formId: routeParam({ params: raw.params, name: "formId" }), submissionId: routeParam({ params: raw.params, name: "submissionId" }) } }),
  handle: async ({ input, deps, authorize }) => {
    const { formId, submissionId } = input;
    await authorizeForms({ authorize, permission: "admin.forms.submissions.read", entityType: "form_submission" }, { entityId: submissionId });

    // Slug first, id second — same rationale as `list-submissions.ts`/`get-by-id.ts`: the
    // Submissions tab URL is /admin/forms/:slug, and the admin form editor passes that same route
    // param straight through as `formId` here.
    const definition = await resolveFormDefinitionByIdOrSlug({ deps, formId });
    if (!definition) rejectFormDefinitionNotFound({ formId });

    const submission = await findSubmissionScopedToDefinition({ deps, definitionId: definition.id, submissionId });
    if (!submission) rejectFormSubmissionNotFound({ submissionId });
    const response = toAdminFormSubmissionResponse({ submission });
    if (deps.formDeliveryStatus?.notificationSummary) response.data.notificationDelivery = await deps.formDeliveryStatus.notificationSummary({ workspaceId: deps.workspaceId, submissionId });
    return ok({ value: response });
  },
});
