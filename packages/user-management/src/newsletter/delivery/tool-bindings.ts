import type { ToolContributor } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import {
  buildNewsletterDeliveryRegistrations,
  newsletterDeliveryDerivedRisk,
  type NewsletterDeliveryToolDeps,
} from "./tool-registrations.js";

/** Product vocabulary, service adapters and approval transport belong to the host. */
export type NewsletterDeliveryHostBindings = Pick<NewsletterDeliveryToolDeps,
  "catalog" | "hostReads" | "buildConfirmationDeps" | "buildSubscriptionsDeps" |
  "buildSendPipelineDeps" | "deliveryCopy" | "reportDeliveryFailure" | "approvalToolHandler">;

export type BoundNewsletterDeliveryToolDeps = Omit<NewsletterDeliveryToolDeps, keyof NewsletterDeliveryHostBindings>;

export interface NewsletterDeliveryBindingPorts {
  bindings: NewsletterDeliveryHostBindings;
  createSurfaces: (required: Record<string, never>, optional?: Record<string, never>) => AssistantSurfaceDeps;
}

/** Bind delivery once; transport stores and host services remain injected. @complexity O(1). */
export function bindNewsletterDeliveryTools(
  { bindings, createSurfaces }: NewsletterDeliveryBindingPorts,
  _optional: Record<string, never> = {},
) {
  const build = (deps: BoundNewsletterDeliveryToolDeps, surfaces: AssistantSurfaceDeps = createSurfaces({})) =>
    buildNewsletterDeliveryRegistrations({ ...deps, ...bindings }, surfaces);
  const contribute = (
    _required: Record<string, never> = {},
    _options: Record<string, never> = {},
  ): ToolContributor<BoundNewsletterDeliveryToolDeps, AssistantSurfaceDeps> => ({
    domain: "newsletter-delivery", build, risk: newsletterDeliveryDerivedRisk,
  });
  return { buildNewsletterDeliveryRegistrations: build, contributeNewsletterDeliveryTools: contribute };
}
