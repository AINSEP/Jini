import type { ToolContributor, ToolExecutionContext } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import {
  buildMailDeliveryRegistrations, mailDeliveryDerivedRisk,
  type CaptureClearPlan, type MailDeliveryToolCollaborators, type MailDeliveryToolDeps,
} from "./delivery-tool-registrations.js";
import { planMailProviderCredential, saveMailProviderCredential } from "./provider-operations.js";
import { buildMailStatusRegistrations, mailStatusDerivedRisk, type MailStatusToolDeps } from "./tool-registrations.js";

export type MailStatusToolCollaborators = Pick<MailStatusToolDeps,
  "approvalToolHandler" | "isMailDeliveryAvailable" | "unavailableNote" | "planMailTestSend" | "readTestRecipient" | "runMailTestSend">;
export type MailStatusHostDeps = Omit<MailStatusToolDeps, keyof MailStatusToolCollaborators>;

/** Bind the host's operations once; contributor builds still receive the live site deps and surfaces. */
export function bindMailStatusTools(
  { collaborators }: { collaborators: MailStatusToolCollaborators },
  _optional: Record<string, never> = {},
) {
  const build = (
    { deps, surfaces }: { deps: MailStatusHostDeps; surfaces: AssistantSurfaceDeps },
    _optional: Record<string, never> = {},
  ) =>
    buildMailStatusRegistrations({ ...deps, ...collaborators }, surfaces);
  const contribute = (_required: Record<string, never> = {}, _optional: Record<string, never> = {}): ToolContributor<MailStatusHostDeps, AssistantSurfaceDeps> =>
    // ToolContributor owns the positional build port; adapt it to the direct host builder.
    ({ domain: "system-mail", build: (deps, surfaces) => build({ deps, surfaces }), risk: mailStatusDerivedRisk });
  return { buildMailStatusRegistrations: build, contributeMailStatusTools: contribute };
}

export interface MailDeliveryHostCollaborators<TDeps extends MailDeliveryToolDeps = MailDeliveryToolDeps> {
  planCaptureClear(required: { deps: TDeps; ctx: ToolExecutionContext }, optional?: Record<string, never>): Promise<CaptureClearPlan>;
}

/** Bind delivery operations without owning the host's capture repo, content kernel or owner check. */
export function bindMailDeliveryTools<TDeps extends MailDeliveryToolDeps = MailDeliveryToolDeps>(
  { collaborators: operations }: { collaborators: Omit<MailDeliveryToolCollaborators, "planCaptureClear"> },
  _optional: Record<string, never> = {},
) {
  const build = (
    { deps, surfaces, collaborators }: { deps: TDeps; surfaces: AssistantSurfaceDeps; collaborators: MailDeliveryHostCollaborators<TDeps> },
    _optional: Record<string, never> = {},
  ) => buildMailDeliveryRegistrations({ deps, surfaces, collaborators: {
    ...operations,
    // Keep host-only capture deps intact when the shared handler re-plans after approval.
    planCaptureClear: ({ ctx }) => collaborators.planCaptureClear({ deps, ctx }),
  } });
  const contribute = (collaborators: MailDeliveryHostCollaborators<TDeps>, _optional: Record<string, never> = {}): ToolContributor<TDeps, AssistantSurfaceDeps> =>
    ({ domain: "system-mail-delivery", build: (deps, surfaces) => build({ deps, surfaces, collaborators }), risk: mailDeliveryDerivedRisk });
  return { buildMailDeliveryRegistrations: build, contributeMailDeliveryTools: contribute };
}

type CredentialSaveArgs = Parameters<typeof saveMailProviderCredential>[0];
export type MailProviderCredentialStore = CredentialSaveArgs["credentials"];

/** Bind a product's category and store adapter without importing that product's credential implementation. */
export function bindMailProviderCredentials<TCredentials>(
  { category, credentialsFrom }: { category: string; credentialsFrom(required: { credentials: TCredentials }): MailProviderCredentialStore },
  _optional: Record<string, never> = {},
) {
  const plan = (required: Omit<Parameters<typeof planMailProviderCredential>[0], "category">, _optional: Record<string, never> = {}) =>
    planMailProviderCredential({ ...required, category });
  const save = (
    required: Omit<CredentialSaveArgs, "category" | "credentials"> & { credentials: TCredentials },
    optional: Parameters<typeof saveMailProviderCredential>[1] = {},
  ) => saveMailProviderCredential({ ...required, category, credentials: credentialsFrom({ credentials: required.credentials }) }, optional);
  return { planMailProviderCredential: plan, saveMailProviderCredential: save };
}
