import { recordFailureCopy } from "@jini-ai/core/errors/reporter";
import { createConsoleLogger } from "@jini-ai/core/primitives";


/**
 * @file Newsletter's half of ADR-049 Decision 4 (ADR-PIPE-011/SPEC-011): maps `agent-tools.ts`'s
 * catalog entries onto existing campaign/list/subscription services as ToolRegistrations.
 * Delivery operations are contributed separately from delivery/tool-registrations.ts.
 *
 * Authorization shape: `@jini-ai/user-management/newsletter/http-error-responses`'s consumers (the admin route specs in Jini's
 * `@jini-ai/cms/admin-http/routes/newsletter/*`) record that "none of Newsletter's domain functions call authorize() ...
 * every admin route therefore asks for its own permission as its first step". Every handler here does the same via
 * the kit's `requireToolPermission` — ADR-021 §2's single evaluation, located where the real route
 * locates it.
 */
import { requireInputRecord, requireString, ToolInputError, type ToolHandler } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/core";

import { cancelCampaign, saveCampaign, type CampaignWriteServiceDeps } from "@jini-ai/user-management/newsletter/campaign-write-service";
import { issueConfirmationToken, type ConfirmationRefusal } from "@jini-ai/user-management/newsletter/confirmation";

import { NewsletterCampaignNotFoundError, NewsletterSubscriptionNotFoundError } from "@jini-ai/user-management/newsletter/errors";

import { archiveList, saveList, type ListsDeps } from "@jini-ai/user-management/newsletter/lists";

import { pauseCampaign } from "@jini-ai/user-management/newsletter/send-pipeline";
import { IMPORT_BATCH_MAX, importSubscriptions, saveSubscription, unsubscribeSubscription, type UnsubscribeSubscriptionDeps } from "@jini-ai/user-management/newsletter/subscriptions";
import type { SubscriptionRow } from "@jini-ai/user-management/newsletter/types";
import type { NewsletterToolDeps } from "./tool-registrations.js";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { toNewsletterSendPipelineDeps } from "./tool-registrations.deps.js";
import { toCampaignToolView, toListToolView, toSubscriptionToolView } from "./tool-registrations.read.js";

/**
 * Assembles `campaign-write-service.ts`'s deps bundle from {@link NewsletterToolDeps} — a local
 * duplicate of `host src/server/inbound/admin-http/routes/newsletter/deps.ts`'s `toCampaignWriteServiceDeps` rather than
 * an import of it, for the same reason `features/settings/tool-registrations.ts`'s header gives for
 * duplicating `toWriteServiceDeps`: importing from the HTTP admin layer would invert this codebase's
 * ports/adapters direction. Each `to*Deps` mapper below carries the identical rationale.
 */
function toCampaignWriteServiceDeps(deps: NewsletterToolDeps): CampaignWriteServiceDeps {
  return {
    campaignRepo: deps.newsletterCampaignRepo,
    listRepo: deps.newsletterListRepo,
    clock: deps.clock,
    ids: deps.idGen,
  };
}

/** Assembles `lists.ts`'s deps bundle — the local twin of `toCampaignWriteServiceDeps` above. */
function toListsDeps(deps: NewsletterToolDeps): ListsDeps {
  return { listRepo: deps.newsletterListRepo, clock: deps.clock, ids: deps.idGen };
}

/** Assembles `subscriptions.ts`'s `unsubscribeSubscription` deps bundle — the local twin of
 * `toCampaignWriteServiceDeps` above. */
function toUnsubscribeSubscriptionDeps(deps: NewsletterToolDeps): UnsubscribeSubscriptionDeps {
  return {
    subscriptionRepo: deps.newsletterSubscriptionRepo,
    consentCapability: deps.membersConsentCapability,
    clock: deps.clock,
  };
}

function confirmationLogger({ deps }: { deps: NewsletterToolDeps }) {
  return deps.logger ?? createConsoleLogger({ prefix: "[newsletter]" });
}

function logRefusedConfirmation({ deps, refusal }: { deps: NewsletterToolDeps; refusal: ConfirmationRefusal | undefined }): void {
  const detail = refusal ? ` (${refusal.errorCode}, ${refusal.retryable ? "retryable" : "not retryable"})` : "";
  confirmationLogger({ deps }).error({ message: `The mail provider refused a newsletter confirmation message${detail}. Check mail configuration.` });
}

export async function resendPendingSubscriptionConfirmation(
  { deps, subscriptionId, signal }: { deps: NewsletterToolDeps; subscriptionId: string; signal: AbortSignal },
  _options: Record<string, never> = {},
) {
  try {
    const subscription = await deps.newsletterSubscriptionRepo.findById({ workspaceId: deps.workspaceId, id: subscriptionId });
    // Constant acknowledgement for missing subscriptions, missing contacts and non-pending records.
    if (!subscription || subscription.status !== "pending") return { delivered: true, mailDeliveryAvailable: true };
    const contact = await deps.newsletterSubscriberDirectory.getContact({ workspaceId: deps.workspaceId, subscriberId: subscription.subscriberId });
    if (signal.aborted) return { confirmed: false, reason: "abandoned", delivered: false, mailDeliveryAvailable: true };
    if (contact) {
      const issued = await issueConfirmationToken({
        deps: deps.buildConfirmationDeps({ deps }),
        input: { workspaceId: deps.workspaceId, subscriptionId: subscription.id, recipientEmail: contact.email },
      });
      // Logged only: the acknowledgement below stays the same for every subscription.
      if (issued.delivered === false) logRefusedConfirmation({ deps, refusal: issued.refusal });
    }
  } catch (error) {
    // A contact-specific failure must not turn this acknowledgement into an enumeration oracle.
    // Keep diagnostics free of addresses, tokens and provider endpoints.
    // Keep the original failure path if diagnostics fail.
    const message = recordFailureCopy({ error, operation: "newsletter.confirmation", step: "Send newsletter confirmation",
      message: "Could not process the confirmation request. Check mail configuration." }, { reporter: deps.reporter });
    try { confirmationLogger({ deps }).error({ message }); } catch { /* Preserve the constant acknowledgement. */ }
  }
  return { delivered: true, mailDeliveryAvailable: true };
}

export function createNewsletterCreateCampaignHandler(deps: NewsletterToolDeps): ToolHandler {
  return async (ctx) => {
  const input = requireInputRecord({ input: ctx.input });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "admin.newsletter.campaign.compose" }, { entityType: "newsletter_campaign" });

  await deps.newsletterReady;
  ctx.signal.throwIfAborted();
  const { campaign } = await saveCampaign({
    deps: toCampaignWriteServiceDeps(deps),
    input: {
      workspaceId: deps.workspaceId,
      actorId: ctx.principal.id,
      // Recorded at write time so the agent-pause hold can tell this campaign from an owner-made one.
      creatorKind: "agent",
      fields: {
        subject: requireString({ input, key: "subject" }),
        preheader: typeof input.preheader === "string" ? input.preheader : null,
        fromName: requireString({ input, key: "fromName" }),
        fromEmail: requireString({ input, key: "fromEmail" }),
        replyTo: requireString({ input, key: "replyTo" }),
        listId: requireString({ input, key: "listId" }),
      },
    },
  });
  return { campaign: toCampaignToolView(campaign) };
};
}

export function createNewsletterUpdateCampaignHandler(deps: NewsletterToolDeps): ToolHandler {
  return async (ctx) => {
  const input = requireInputRecord({ input: ctx.input });
  const campaignId = requireString({ input, key: "campaignId" });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "admin.newsletter.campaign.compose" }, { entityType: "newsletter_campaign" });

  await deps.newsletterReady;
  const existing = await deps.newsletterCampaignRepo.findById({ workspaceId: deps.workspaceId, id: campaignId });
  if (!existing) throw new NewsletterCampaignNotFoundError(`campaign ${campaignId} was not found`);

  ctx.signal.throwIfAborted();
  const { campaign } = await saveCampaign({
    deps: toCampaignWriteServiceDeps(deps),
    input: {
      workspaceId: deps.workspaceId,
      id: campaignId,
      actorId: ctx.principal.id,
      fields: {
        subject: typeof input.subject === "string" ? input.subject : existing.subject,
        preheader: input.preheader === null || typeof input.preheader === "string" ? input.preheader : existing.preheader,
        fromName: typeof input.fromName === "string" ? input.fromName : existing.fromName,
        fromEmail: typeof input.fromEmail === "string" ? input.fromEmail : existing.fromEmail,
        replyTo: typeof input.replyTo === "string" ? input.replyTo : existing.replyTo,
        listId: typeof input.listId === "string" ? input.listId : existing.listId,
      },
    },
  });
  return { campaign: toCampaignToolView(campaign) };
};
}

export function createNewsletterCancelCampaignHandler(deps: NewsletterToolDeps): ToolHandler {
  return async (ctx) => {
  const campaignId = requireString({ input: requireInputRecord({ input: ctx.input }), key: "campaignId" });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "admin.newsletter.campaign.compose" }, { entityType: "newsletter_campaign" });

  await deps.newsletterReady;
  ctx.signal.throwIfAborted();
  const { campaign } = await cancelCampaign({
    deps: toCampaignWriteServiceDeps(deps),
    input: { workspaceId: deps.workspaceId, id: campaignId, actorId: ctx.principal.id },
  });
  return { campaign: toCampaignToolView(campaign) };
};
}

export function createNewsletterPauseCampaignHandler(deps: NewsletterToolDeps): ToolHandler {
  return async (ctx) => {
  const campaignId = requireString({ input: requireInputRecord({ input: ctx.input }), key: "campaignId" });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "admin.newsletter.campaign.send" }, { entityType: "newsletter_campaign" });

  await deps.newsletterReady;
  const { campaign } = await pauseCampaign({ deps: toNewsletterSendPipelineDeps(deps), input: { workspaceId: deps.workspaceId, campaignId } });
  return { campaign: toCampaignToolView(campaign) };
};
}

export function createNewsletterCreateListHandler(deps: NewsletterToolDeps): ToolHandler {
  return async (ctx) => {
  const input = requireInputRecord({ input: ctx.input });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "admin.newsletter.list.manage" }, { entityType: "newsletter_list" });

  await deps.newsletterReady;
  ctx.signal.throwIfAborted();
  const { list } = await saveList({
    deps: toListsDeps(deps),
    input: { workspaceId: deps.workspaceId, name: requireString({ input, key: "name" }), slug: requireString({ input, key: "slug" }) },
  });
  return { list: toListToolView(list) };
};
}

export function createNewsletterArchiveListHandler(deps: NewsletterToolDeps): ToolHandler {
  return async (ctx) => {
  const listId = requireString({ input: requireInputRecord({ input: ctx.input }), key: "listId" });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "admin.newsletter.list.manage" }, { entityType: "newsletter_list" });

  await deps.newsletterReady;
  ctx.signal.throwIfAborted();
  const { list } = await archiveList({ deps: toListsDeps(deps), input: { workspaceId: deps.workspaceId, id: listId } });
  return { list: toListToolView(list) };
};
}

export function createNewsletterCreateSubscriptionHandler(deps: NewsletterToolDeps): ToolHandler {
  return async (ctx) => {
  const input = requireInputRecord({ input: ctx.input });
  const listId = requireString({ input, key: "listId" });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "admin.newsletter.subscriber.manage" }, { entityType: "newsletter_subscription" });

  await deps.newsletterReady;
  const source = typeof input.source === "string" ? (input.source as SubscriptionRow["source"]) : "admin";
  ctx.signal.throwIfAborted();
  const { subscription, delivered, refusal } = await saveSubscription({
    deps: deps.buildSubscriptionsDeps({ deps }),
    input: { workspaceId: deps.workspaceId, listId, subscriberId: requireString({ input, key: "subscriberId" }), source },
  });
  if (delivered !== false) return { subscription: toSubscriptionToolView(subscription) };
  logRefusedConfirmation({ deps, refusal });
  return { subscription: toSubscriptionToolView(subscription), delivered, refusal,
    note: "The subscription was saved, but the mail provider refused its confirmation message. Check mail configuration, then resend it." };
};
}

function parseSubscriberIds(value: unknown): string[] {
  // Validate the full batch before opening the import loop or sending any mail.
  if (!Array.isArray(value) || value.length < 1 || value.length > IMPORT_BATCH_MAX) {
    throw new ToolInputError({ message: `Provide between 1 and ${IMPORT_BATCH_MAX} subscriber IDs.` });
  }
  const ids = value.map(subscriberId => requireString({ input: { subscriberId }, key: "subscriberId" }));
  // A repeated ID would unnecessarily resend and supersede its confirmation link.
  if (new Set(ids).size !== ids.length) throw new ToolInputError({ message: "Subscriber IDs must be distinct." });
  return ids;
}

export function createNewsletterImportSubscriptionsHandler(deps: NewsletterToolDeps): ToolHandler {
  return async ctx => {
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }),
      workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "admin.newsletter.subscriber.manage" },
    { entityType: "newsletter_subscription" });
    const input = requireInputRecord({ input: ctx.input });
    const listId = requireString({ input, key: "listId" });
    const subscribers = parseSubscriberIds(input.subscriberIds).map(subscriberId => ({ subscriberId, source: "import" as const }));
    await deps.newsletterReady;
    const { created, failed, undelivered } = await importSubscriptions({
      deps: deps.buildSubscriptionsDeps({ deps }),
      input: { workspaceId: deps.workspaceId, listId, subscribers },
    }, { signal: ctx.signal });
    return { created: created.map(toSubscriptionToolView),
      // An internal failure can contain raw provider details.
      failed: failed.map(row => row.code === "INTERNAL_ERROR" ? { ...row, message: "Could not import this subscription." } : row),
      ...(undelivered === undefined ? {} : { undelivered }),
    };
  };
}

export function createNewsletterRemoveSubscriptionHandler(deps: NewsletterToolDeps): ToolHandler {
  return async (ctx) => {
  const input = requireInputRecord({ input: ctx.input });
  const listId = requireString({ input, key: "listId" });
  const subscriptionId = requireString({ input, key: "subscriptionId" });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "admin.newsletter.subscriber.manage" }, { entityType: "newsletter_subscription" });

  await deps.newsletterReady;
  const existing = await deps.newsletterSubscriptionRepo.findById({ workspaceId: deps.workspaceId, id: subscriptionId });
  if (!existing || existing.listId !== listId) {
    throw new NewsletterSubscriptionNotFoundError(`subscription ${subscriptionId} was not found`);
  }

  const { subscription } = await unsubscribeSubscription({
    deps: toUnsubscribeSubscriptionDeps(deps),
    input: { workspaceId: deps.workspaceId, id: subscriptionId },
  });
  return { subscription: toSubscriptionToolView(subscription) };
};
}

type PreparedResend = { settled: object } | { subscriptionId: string; email: string | undefined };

/** Returns the mail-off answer for a non-delivering adapter, before any card or lookup. */
function resendMailOff(deps: NewsletterToolDeps) {
  const driver = deps.mailer.capabilities().driver;
  if (driver !== "console" && driver !== "memory") return null;
  return { delivered: false, mailDeliveryAvailable: false, note: "Email sending is not configured. Configure an SMTP credential or a mail adapter in Agent Plugins to send real email." };
}

async function requireResendPermission(deps: NewsletterToolDeps, principalId: string): Promise<void> {
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId, permission: "admin.newsletter.subscriber.manage" }, { entityType: "newsletter_subscription" });
}

/** The address shown on the card, to the person only. A failed lookup must look like any other. */
async function pendingRecipient(deps: NewsletterToolDeps, subscriptionId: string): Promise<string | undefined> {
  try {
    const subscription = await deps.newsletterSubscriptionRepo.findById({ workspaceId: deps.workspaceId, id: subscriptionId });
    if (!subscription || subscription.status !== "pending") return undefined;
    return (await deps.newsletterSubscriberDirectory.getContact({ workspaceId: deps.workspaceId, subscriberId: subscription.subscriberId }))?.email;
  } catch (error) {
    // The card only loses its "To" line. Diagnostics stay free of addresses.
    recordFailureCopy({ error, operation: "newsletter.confirmation", step: "Look up confirmation recipient",
      message: "Could not look up the confirmation recipient." }, { reporter: deps.reporter });
    return undefined;
  }
}

function prepareResend(deps: NewsletterToolDeps) {
  return async ({ ctx }: { ctx: Parameters<ToolHandler>[0] }): Promise<PreparedResend> => {
    const subscriptionId = requireString({ input: requireInputRecord({ input: ctx.input }), key: "subscriptionId" });
    await requireResendPermission(deps, ctx.principal.id);
    await deps.newsletterReady;
    const mailOff = resendMailOff(deps);
    if (mailOff) return { settled: mailOff };
    return { subscriptionId, email: await pendingRecipient(deps, subscriptionId) };
  };
}

/** Every id gets the same card and answers, so approval cannot reveal whether a subscription exists. */
function describeResend({ prepared }: { prepared: PreparedResend }) {
  const spec = { toolId: "newsletter_resend_confirmation", errorCode: "NEWSLETTER", title: "Resend this confirmation email?", confirmLabel: "Send confirmation email" };
  if ("settled" in prepared) return { ...spec, details: [] };
  const to = prepared.email === undefined ? [] : [{ label: "To", value: prepared.email }];
  return { ...spec, details: [{ label: "Subscription", value: prepared.subscriptionId }, ...to] };
}

export function createNewsletterResendConfirmationHandler(deps: NewsletterToolDeps, surfaces?: AssistantSurfaceDeps): ToolHandler {
  if (!deps.approvalToolHandler || !surfaces) {
    return async () => {
      throw new ToolInputError({ message: "NEWSLETTER_NO_CONFIRMATION_CHANNEL: newsletter_resend_confirmation: this host has not set up an approval card for this tool. Nothing was sent." });
    };
  }
  return deps.approvalToolHandler<PreparedResend>({ surfaces, prepare: prepareResend(deps), describe: describeResend,
    run: async ({ ctx, prepared }) => {
      if ("settled" in prepared) return prepared.settled;
      // Authorization and mail configuration may change while the human reads the card.
      await requireResendPermission(deps, ctx.principal.id);
      return resendMailOff(deps) ?? resendPendingSubscriptionConfirmation({ deps, subscriptionId: prepared.subscriptionId, signal: ctx.signal });
    },
  }, { flag: "delivered", ask: ({ prepared }) => !("settled" in prepared) });
}
