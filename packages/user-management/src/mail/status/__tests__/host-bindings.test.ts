import { expect, it, vi } from "vitest";
import { isReadOnlyTool, type ToolExecutionContext } from "@jini-ai/core";
import type { PositionalMailer, MailProviderConfiguration } from "@jini-ai/core/contracts/mail";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { bindMailDeliveryTools, bindMailProviderCredentials, bindMailStatusTools, type MailStatusToolCollaborators } from "../host-bindings.js";
import { mailDeliveryDerivedRisk, type CaptureClearPlan, type MailDeliveryToolCollaborators, type MailDeliveryToolDeps } from "../delivery-tool-registrations.js";
import { mailStatusDerivedRisk } from "../tool-registrations.js";
import type { MailProviderControl } from "../provider-operations.js";

const ctx: ToolExecutionContext = { executionId: "e", principal: { id: "owner" }, run: { id: "r" }, input: {}, signal: new AbortController().signal };
const surfaces = { surfaceExchanges: {} } as AssistantSurfaceDeps;
const mailer: PositionalMailer = {
  capabilities: () => ({ driver: "capture", supportsIdempotencyKey: true, supportsWebhookFeedback: false, supportsAttachments: false, maxBatchSize: 1 }),
  send: async () => { throw new Error("No sends expected"); }, sendBatch: async () => [],
};
const approvalToolHandler: MailDeliveryToolCollaborators["approvalToolHandler"] = ({ prepare, run }) => async (ctx, optional = {}) =>
  run({ ctx, prepared: await prepare({ ctx }, optional), confirmer: { id: ctx.principal.id, kind: "user" } }, optional);
const statusOperations: MailStatusToolCollaborators = {
  approvalToolHandler, isMailDeliveryAvailable: () => false, unavailableNote: "Host mail is unavailable.",
  readTestRecipient: () => undefined,
  planMailTestSend: async () => { throw new Error("No test sends expected"); },
  runMailTestSend: async () => { throw new Error("No test sends expected"); },
};
const deliveryOperations: Omit<MailDeliveryToolCollaborators, "planCaptureClear"> = {
  approvalToolHandler,
  deps: {
    getMailActivity: async () => null, listMailActivity: async () => [], listMailSuppressions: async () => [],
    MailActivityForbiddenError: class extends Error {}, MailActivityUnavailableError: class extends Error {}, MailSuppressionsUnavailableError: class extends Error {},
    planMailSuppressionRemoval: async () => { throw new Error("No suppression writes expected"); },
    readMailActivityId: () => ({ idempotencyKey: "key", recipient: "a@example.test" }),
    readMailActivityQuery: () => ({ limit: 10, filter: {} }), readMailSuppressionQuery: () => ({ limit: 10, filter: {} }),
    readMailSuppressionRemoval: () => ({ address: "a@example.test", scope: "all", reason: "reviewed" }),
    runMailSuppressionRemoval: async () => { throw new Error("No suppression writes expected"); },
    readMailFeedbackSetup: async () => ({}), mailUseReadinessDepsFrom: deps => deps, readMailUseReadiness: async () => ({ uses: [] }),
  },
};
const hostDeps = { workspaceId: "ws", mailer, authorize: async () => ({ allowed: true, reason: "grant" }),
  listCustomCredentials: async () => [], mailWebhookSecretLabels: () => ["current", "previous"] as const } satisfies MailDeliveryToolDeps;

it("the status contributor registers the diagnostic under its own domain and binds host copy", async () => {
  const receivedSurfaces: AssistantSurfaceDeps[] = [];
  const bound = bindMailStatusTools({ collaborators: { ...statusOperations, approvalToolHandler: (required, optional) => {
    receivedSurfaces.push(required.surfaces);
    return approvalToolHandler(required, optional);
  } } });
  const contributor = bound.contributeMailStatusTools();
  expect(contributor.domain).toBe("system-mail");
  expect(contributor.risk).toBe(mailStatusDerivedRisk);
  const registration = contributor.build(hostDeps, surfaces).find(r => r.descriptor.id === "system_get_mail_status")!;
  expect(receivedSurfaces).toHaveLength(2);
  for (const received of receivedSurfaces) expect(received).toBe(surfaces);
  expect(await registration.handler(ctx, {})).toEqual({ mailDeliveryAvailable: false, driver: "capture", note: "Host mail is unavailable." });
});

it.each([false, true])("the direct status builder accepts deps and live surfaces in one object (explicit options: %s)", async explicitOptions => {
  const receivedSurfaces: AssistantSurfaceDeps[] = [];
  const bound = bindMailStatusTools({ collaborators: { ...statusOperations, approvalToolHandler: (required, optional) => {
    receivedSurfaces.push(required.surfaces);
    return approvalToolHandler(required, optional);
  } } });
  const liveSurfaces = { surfaceExchanges: {} } as AssistantSurfaceDeps;
  const authorize = vi.fn(async () => ({ allowed: true, reason: "grant" }));
  const deps = { ...hostDeps, workspaceId: "live-workspace", authorize };
  const required = { deps, surfaces: liveSurfaces };
  const registrations = explicitOptions ? bound.buildMailStatusRegistrations(required, {}) : bound.buildMailStatusRegistrations(required);
  expect(registrations.map(r => r.descriptor.id)).toEqual(["system_get_mail_status", "mail_set_provider", "mail_send_test"]);
  expect(receivedSurfaces).toHaveLength(2);
  for (const received of receivedSurfaces) expect(received).toBe(liveSurfaces);
  const registration = registrations.find(r => r.descriptor.id === "system_get_mail_status")!;
  expect(await registration.handler(ctx, {})).toEqual({ mailDeliveryAvailable: false, driver: "capture", note: "Host mail is unavailable." });
  expect(authorize).toHaveBeenCalledWith({ principalId: "owner", permission: "admin.forms.manage", workspaceId: "live-workspace", entityType: "mail" });
});

it("delivery contributors preserve host-only capture deps through both plans and clear only the approved revision", async () => {
  const deps = { ...hostDeps, captureStore: { id: "host-store" } };
  const bound = bindMailDeliveryTools<typeof deps>({ collaborators: deliveryOperations });
  const clear = vi.fn(async () => ({ cleared: true as const, deleted: 2 }));
  const planCaptureClear = vi.fn(async ({ deps: candidate, ctx: caller }: { deps: typeof deps; ctx: ToolExecutionContext }): Promise<CaptureClearPlan> => {
    expect(candidate).toBe(deps);
    expect(caller).toBe(ctx);
    return { plan: { count: 2, newestAt: "now" }, revision: candidate.captureStore.id, clear };
  });
  const contributor = bound.contributeMailDeliveryTools({ planCaptureClear });
  expect([contributor.domain, contributor.risk]).toEqual(["system-mail-delivery", mailDeliveryDerivedRisk]);
  const registrations = contributor.build(deps, surfaces);
  expect(registrations.slice(0, 3).map(r => r.descriptor.id)).toEqual(["mail_get_readiness", "mail_list_activity", "mail_get_activity"]);
  for (const registration of registrations.slice(0, 3)) {
    expect(isReadOnlyTool({ descriptor: registration.descriptor })).toBe(true);
    expect(mailDeliveryDerivedRisk.get(registration.descriptor.id)).toBe("none");
  }
  expect(registrations.map(r => r.descriptor.id)).toEqual(bound.buildMailDeliveryRegistrations({ deps, surfaces, collaborators: { planCaptureClear } }).map(r => r.descriptor.id));
  expect(await registrations.find(r => r.descriptor.id === "mail_clear_captured")!.handler(ctx, {})).toEqual({ cleared: true, deleted: 2 });
  expect(planCaptureClear).toHaveBeenCalledTimes(2);
  expect(clear).toHaveBeenCalledOnce();
});

const provider: MailProviderConfiguration = { id: "smtp", label: "SMTP", origin: "plugin", hosted: true, lanes: [], capabilities: { feedback: false, domainVerification: false },
  credential: { required: true, saved: false, label: "smtp-key" }, selectable: false, setup: { fields: [] } };
function credentialHarness() {
  const calls: unknown[] = [];
  const credentials = {
    create: async (input: unknown) => { calls.push(input); return { id: "key" }; },
    describe: async () => ({ id: "key", username: "retained" }),
    update: async (input: unknown) => { calls.push(input); return { id: "key", username: "retained" }; },
  };
  const control: MailProviderControl = { check: async () => ({ ok: true, label: "SMTP" }), select: vi.fn(),
    describe: async () => ({ setting: { transactional: null, bulk: null }, providers: [provider], refusals: [] }), invalidate: () => { calls.push("invalidate"); } };
  const bound = bindMailProviderCredentials({ category: "host-category", credentialsFrom: (required: { credentials: typeof credentials }) => required.credentials });
  return { calls, credentials, control, ...bound };
}

it("credential bindings use the host category and per-call store, forwarding attachment before invalidation", async () => {
  const h = credentialHarness();
  expect((await h.planMailProviderCredential({ control: h.control, providerId: "smtp" })).credential.category).toBe("host-category");
  const attachment = { savedResult: vi.fn(async (input: unknown) => { h.calls.push(input); }) };
  const input = { control: h.control, credentials: h.credentials, workspaceId: "ws", providerId: "smtp", input: { token: "secret" } };
  await h.saveMailProviderCredential(input, { projectKeys: attachment });
  expect(h.calls).toEqual([{ workspaceId: "ws", label: "smtp-key", category: "host-category", baseUrl: undefined, connection: { token: "secret" } },
    { result: { saved: true, credential: { id: "key" } } }, "invalidate"]);
  const alternate = { ...h.credentials, create: vi.fn(async () => ({ id: "alternate" })) };
  await h.saveMailProviderCredential({ ...input, credentials: alternate });
  expect(alternate.create).toHaveBeenCalledOnce();
  expect(h.control.select).not.toHaveBeenCalled();
});

it("credential rotation keeps the stored username and propagates store failure without attachment or invalidation", async () => {
  const h = credentialHarness();
  const rotating = { ...provider, credential: { ...provider.credential, saved: true, credentialId: "key" } };
  h.control.describe = async () => ({ setting: { transactional: null, bulk: null }, providers: [rotating], refusals: [] });
  const input = { control: h.control, credentials: h.credentials, workspaceId: "ws", providerId: "smtp", input: { token: "replacement" } };
  await h.saveMailProviderCredential(input);
  expect(h.calls).toEqual([{ workspaceId: "ws", id: "key", connection: { token: "replacement" }, username: "retained" }, "invalidate"]);
  h.calls.length = 0;
  const failure = new Error("Store unavailable");
  const credentials = { ...h.credentials, update: async () => { throw failure; } };
  const savedResult = vi.fn();
  await expect(h.saveMailProviderCredential({ ...input, credentials }, { projectKeys: { savedResult } })).rejects.toBe(failure);
  expect(h.calls).toEqual([]);
  expect(savedResult).not.toHaveBeenCalled();
  expect(h.control.select).not.toHaveBeenCalled();
});
