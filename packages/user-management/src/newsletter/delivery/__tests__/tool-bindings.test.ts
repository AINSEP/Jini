import { beforeEach, expect, it, vi } from "vitest";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { bindNewsletterDeliveryTools, type NewsletterDeliveryHostBindings, type BoundNewsletterDeliveryToolDeps } from "../tool-bindings.js";
import { buildNewsletterDeliveryRegistrations, newsletterDeliveryDerivedRisk } from "../tool-registrations.js";

vi.mock("../tool-registrations.js", () => ({
  buildNewsletterDeliveryRegistrations: vi.fn(() => []),
  newsletterDeliveryDerivedRisk: new Map([["newsletter_send_test", "mutates-durable-state"]]),
}));

beforeEach(() => { vi.clearAllMocks(); });

function fixture(_required: Record<string, never>, _optional: Record<string, never> = {}) {
  const bindings: NewsletterDeliveryHostBindings = {
    catalog: [], hostReads: {} as NewsletterDeliveryHostBindings["hostReads"],
    buildConfirmationDeps: vi.fn(), buildSubscriptionsDeps: vi.fn(), buildSendPipelineDeps: vi.fn(),
    approvalToolHandler: vi.fn(), reportDeliveryFailure: vi.fn(),
    deliveryCopy: { mailOff: "Mail is off", processingAttention: "Check delivery", scheduled: "Saved date",
      ownerOnly: "Use the owner", ownerEmailMissing: "Set an owner email", testNotAccepted: "Try again",
      launchGateBlocked: () => "Enable sending" },
  };
  const createSurfaces = vi.fn(() => ({ surfaceExchanges: {} } as AssistantSurfaceDeps));
  const bound = bindNewsletterDeliveryTools({ bindings, createSurfaces }, {});
  const deps = { workspaceId: "host-workspace" } as BoundNewsletterDeliveryToolDeps;
  return { bindings, createSurfaces, bound, deps };
}

it("uses the caller's shared exchange store without creating a private store", () => {
  const h = fixture({});
  const surfaces = { surfaceExchanges: {} } as AssistantSurfaceDeps;
  h.bound.buildNewsletterDeliveryRegistrations(h.deps, surfaces);
  expect(h.createSurfaces).not.toHaveBeenCalled();
  expect(vi.mocked(buildNewsletterDeliveryRegistrations).mock.calls[0]?.[1]).toBe(surfaces);
});

it("creates a fresh injected fallback store only for isolated builds", () => {
  const h = fixture({});
  expect(h.createSurfaces).not.toHaveBeenCalled();
  h.bound.buildNewsletterDeliveryRegistrations(h.deps);
  h.bound.buildNewsletterDeliveryRegistrations(h.deps);
  expect(h.createSurfaces.mock.calls).toEqual([[{}], [{}]]);
  const calls = vi.mocked(buildNewsletterDeliveryRegistrations).mock.calls;
  expect(calls[0]?.[1]).toBe(h.createSurfaces.mock.results[0]?.value);
  expect(calls[1]?.[1]).toBe(h.createSurfaces.mock.results[1]?.value);
  expect(calls[0]?.[1].surfaceExchanges).not.toBe(calls[1]?.[1].surfaceExchanges);
});

it("forwards host ports unchanged and prevents runtime deps from replacing approval policy", () => {
  const h = fixture({});
  const untrustedApproval = vi.fn();
  const deps = { ...h.deps, approvalToolHandler: untrustedApproval };
  h.bound.buildNewsletterDeliveryRegistrations(deps);
  const received = vi.mocked(buildNewsletterDeliveryRegistrations).mock.calls[0]![0];
  expect(received).toEqual({ ...deps, ...h.bindings });
  expect(received.approvalToolHandler).toBe(h.bindings.approvalToolHandler);
  expect(deps.approvalToolHandler).toBe(untrustedApproval);
  expect(h.deps).toEqual({ workspaceId: "host-workspace" });
});

// The owner-test integration stays in the host; contributor identity and risk belong with this binding.
it("contributes the bound builder under the separate delivery domain and retains its risk map", () => {
  const h = fixture({});
  const contributor = h.bound.contributeNewsletterDeliveryTools({}, {});
  expect(contributor.domain).toBe("newsletter-delivery");
  expect(contributor.risk).toBe(newsletterDeliveryDerivedRisk);
  expect(contributor.build).toBe(h.bound.buildNewsletterDeliveryRegistrations);
});
