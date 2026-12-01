import type { FormSubmissionRepoPort } from "./ports.js";

/** A cross-form submission is indistinguishable from a missing row at every caller's boundary. */
export async function findSubmissionScopedToDefinition({ deps, definitionId, submissionId }: { deps: { workspaceId: string; formSubmissionRepo: Pick<FormSubmissionRepoPort, "findById"> }; definitionId: string; submissionId: string }, _optional = {}) {
  const submission = await deps.formSubmissionRepo.findById({ workspaceId: deps.workspaceId, id: submissionId });
  return submission && submission.formDefinitionId === definitionId ? submission : undefined;
}

