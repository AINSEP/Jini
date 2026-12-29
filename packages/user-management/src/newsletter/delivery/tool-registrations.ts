import { toolMetadata } from '@jini-ai/core/tool-metadata/newsletter';
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
/**
 * Newsletter delivery registrations over the existing send pipeline and campaign write services.
 * Subscriber delivery uses browser-only confirmation; test recipients resolve from the owner profile.
 */
import { ToolInputError, type ToolHandler } from "@jini-ai/core";
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, requireString, type AgentToolSideEffect, type ToolRegistration } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/core";
import type { UserRepoPort } from "@jini-ai/core/contracts/site/user-management";
import type { ToolContributor } from "@jini-ai/core";
import { ToolPermissionDeniedError as ForbiddenError } from "@jini-ai/core";
import { forbiddenRule } from "@jini-ai/core/model-facing-tool-errors";
import { withModelFacingErrors } from "@jini-ai/core/model-facing-tool-errors";

import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { AgentToolDefinition } from "@jini-ai/core";
import { isValidScheduleTimestamp, scheduleCampaign } from "../campaign-write-service.js";
import type { HumanConfirmSpec } from "@jini-ai/core/contracts/site/human-confirm";
import type { ToolExecutionContext, ToolExecutionOptions, HumanConfirmer } from "@jini-ai/core";
import type { CampaignRecord } from "../types.js";
import { NewsletterCampaignNotEditableError, NewsletterCampaignNotFoundError, NewsletterLaunchGateBlockedError, NewsletterValidationError } from "../errors.js";
import { evaluateLaunchGate } from "../launch-gate.js";
import { authorizeSend, claimBatch, completeIfDrained, freezeAudience, resumeCampaign, sendTestCampaign } from "../send-pipeline.js";
import type { NewsletterToolDeps } from "../tool-registrations.js";
import { toNewsletterSendPipelineDeps } from "../tool-registrations.deps.js";

const MUTATES_DURABLE_STATE = "mutates-durable-state" as const;

/** Owner identity is injected by composition; recipient addresses never come from tool input. */
export interface NewsletterDeliveryToolDeps extends NewsletterToolDeps {
  deliveryCopy: {
    mailOff: string; processingAttention: string; scheduled: string; ownerOnly: string; ownerEmailMissing: string; testNotAccepted: string;
    launchGateBlocked: (unmetPreconditions: readonly string[]) => string;
  };
  reportDeliveryFailure: (message: string, diagnostic: string) => void;
  approvalToolHandler<TPrepared>(required: {
    surfaces: AssistantSurfaceDeps;
    prepare: (required: { ctx: ToolExecutionContext }, optional: ToolExecutionOptions) => Promise<TPrepared>;
    describe: (required: { ctx: ToolExecutionContext; prepared: TPrepared }) => HumanConfirmSpec | Promise<HumanConfirmSpec>;
    run: (required: { ctx: ToolExecutionContext; prepared: TPrepared; confirmer: HumanConfirmer; choice?: string }, optional: ToolExecutionOptions) => Promise<unknown>;
  }, optional?: { flag?: string; ask?: (required: { prepared: TPrepared }) => boolean; declined?: (required: { reason: "declined" | "expired" | "abandoned"; prepared?: TPrepared }) => unknown }): ToolHandler;
  ownerPrincipalId: Promise<string>;
  userRepo: Pick<UserRepoPort, "findByPrincipalId">;
}

const campaignIdSchema = { type: "string", minLength: 1 } as const;
// Real campaign mail cannot be undone; resume continues that same effect for the remaining audience,
// and scheduling expresses future-send intent. Browser-only human confirmation gates these tools.
// Test mail resolves the owner's stored address: accepting an arbitrary model-supplied recipient
// would allow attacker-chosen addresses to receive attacker-influenced campaign content.
/** Newsletter delivery catalog, separate from composition/list management. */
const campaignExample = { campaignId: "example-campaign" };

export const newsletterDeliveryAgentToolCatalog: AgentToolDefinition[] = [
  {
    name: "newsletter_send_test",
    inputExample: campaignExample,
    purpose: "Send a test copy of a newsletter campaign to the site owner's stored email after human confirmation.",
    description: `Sends a test copy of an existing newsletter campaign only to the site owner's stored email address, after a browser confirmation card showing that address.
Use when: Previewing a newsletter issue in the site owner's own inbox before sending to subscribers.
Don't use when: Launching a campaign to subscribers — use newsletter_send_campaign instead; scheduling a future send date — use newsletter_schedule_campaign instead; editing campaign text — use newsletter_update_campaign instead.
Arguments: campaignId (required non-empty string) from newsletter_list_campaigns. Never accepts recipient email addresses or any other properties.
Returns: { delivered: true, mailDeliveryAvailable: true } on provider acceptance (not guaranteed inbox delivery), { delivered: false, mailDeliveryAvailable: true, note } if the provider rejected the test, { delivered: false, mailDeliveryAvailable: false, note } when mail delivery is disabled, or { delivered: false, cancelled, reason?, note } if the card is declined, expires or the run ends.
Side effects: Opens a human confirmation card; on confirmation, sends one outbound test email to the site owner's stored address. Sends nothing if declined or cancelled; does not email subscribers or change campaign status.
Fails when: NEWSLETTER_FORBIDDEN, NEWSLETTER_CAMPAIGN_NOT_FOUND, NEWSLETTER_VALIDATION_FAILED, or ToolInputError for extra fields, missing campaignId, missing owner email, unmet launch-gate preconditions (NewsletterLaunchGateBlockedError), or unavailable confirmation channel.
Keywords: test newsletter, preview email campaign, send proof to owner. Examples: "Send me a test copy of this newsletter first." "Email a preview of the draft campaign to my inbox."`,
    sideEffects: MUTATES_DURABLE_STATE, authorization: { permission: "admin.newsletter.campaign.send_test" },
    inputSchema: { type: "object", additionalProperties: false, required: ["campaignId"], properties: { campaignId: campaignIdSchema } },
  },
  {
    name: "newsletter_send_campaign",
    inputExample: campaignExample,
    purpose: "Launch an existing newsletter campaign to its subscriber list after human confirmation.",
    description: `Launches an existing newsletter campaign to its subscriber list after a browser confirmation card.
Use when: Sending a scheduled newsletter issue to subscribers now after human review and confirmation.
Don't use when: Sending a test proof to the owner — use newsletter_send_test instead; saving a scheduled date — use newsletter_schedule_campaign instead; resuming a paused send — use newsletter_resume_campaign instead; creating or editing a draft — use newsletter_create_campaign or newsletter_update_campaign. To move a draft into scheduled status before launch, use newsletter_schedule_campaign.
Arguments: campaignId (required non-empty string) from newsletter_list_campaigns.
Returns: { confirmed: true, started: true, campaignId, status, delivered: false, mailDeliveryAvailable: true, note? } once confirmed (launch is not inbox delivery; note appears if fan-out needs send-log review), { confirmed: false, reason, delivered: false, mailDeliveryAvailable: true } if declined/expired/abandoned, or { delivered: false, mailDeliveryAvailable: false, note } if mail delivery is off.
Side effects: Opens a human confirmation card, commits campaign authorization, freezes the subscriber audience snapshot, and starts outbound batch delivery; cannot be undone once sent.
Fails when: NEWSLETTER_FORBIDDEN, NEWSLETTER_CAMPAIGN_NOT_FOUND, NEWSLETTER_CAMPAIGN_NOT_EDITABLE, NEWSLETTER_VALIDATION_FAILED, NEWSLETTER_STALE_CONFIRMATION (ToolInputError), or ToolInputError for missing campaignId, unmet launch-gate preconditions (NewsletterLaunchGateBlockedError), or unavailable confirmation channel.
Keywords: send newsletter, launch email campaign, email subscribers now. Examples: "Send this newsletter to all subscribers now." "Go ahead and launch the email campaign."`,
    sideEffects: MUTATES_DURABLE_STATE, authorization: { permission: "admin.newsletter.campaign.send" },
    inputSchema: { type: "object", additionalProperties: false, required: ["campaignId"], properties: { campaignId: campaignIdSchema } },
  },
  {
    name: "newsletter_schedule_campaign",
    inputExample: { ...campaignExample, scheduledAt: "2035-04-15T09:00:00Z" },
    purpose: "Save a scheduled send timestamp on a draft newsletter campaign after confirmation.",
    description: `Saves a scheduled send date and time on a draft newsletter campaign after a human confirmation card.
Use when: Recording when a draft newsletter issue should go out to subscribers. Automatic timed delivery is not wired; call newsletter_send_campaign when due.
Don't use when: Sending to subscribers immediately — use newsletter_send_campaign instead; sending a test to the owner — use newsletter_send_test instead; cancelling a campaign — use newsletter_cancel_campaign instead.
Arguments: campaignId (required non-empty string) from newsletter_list_campaigns. scheduledAt (required string) must be a valid ISO date-time with an explicit timezone (e.g. "2035-04-15T09:00:00Z").
Returns: { confirmed: true, scheduled: true, campaignId, status, scheduledAt, delivered: false, mailDeliveryAvailable: true, note } on confirmation, { confirmed: false, reason, delivered: false, mailDeliveryAvailable: true } if declined/expired/abandoned, or { delivered: false, mailDeliveryAvailable: false, note } if mail delivery is off.
Side effects: Opens a human confirmation card and persists the campaign's scheduled status and scheduledAt timestamp; does not send email automatically when the time arrives.
Fails when: NEWSLETTER_FORBIDDEN, NEWSLETTER_CAMPAIGN_NOT_FOUND, NEWSLETTER_CAMPAIGN_NOT_EDITABLE, NEWSLETTER_VALIDATION_FAILED (invalid scheduledAt format/timezone), NEWSLETTER_STALE_CONFIRMATION (ToolInputError), or ToolInputError for missing fields or unavailable confirmation channel.
Keywords: schedule newsletter, set campaign send date, plan email blast. Examples: "Schedule this newsletter for Friday at 9 AM UTC." "Set a future send date on my draft email campaign."`,
    sideEffects: MUTATES_DURABLE_STATE, authorization: { permission: "admin.newsletter.campaign.schedule" },
    inputSchema: { type: "object", additionalProperties: false, required: ["campaignId", "scheduledAt"], properties: { campaignId: campaignIdSchema, scheduledAt: { type: "string", format: "date-time", description: "ISO date-time with explicit timezone." } } },
  },
  {
    name: "newsletter_resume_campaign",
    inputExample: campaignExample,
    purpose: "Resume delivery of a paused newsletter campaign after human confirmation.",
    description: `Resumes outbound subscriber delivery for a paused newsletter campaign after a human confirmation card.
Use when: Continuing delivery of remaining recipients after a campaign was paused with newsletter_pause_campaign.
Don't use when: Launching a scheduled campaign for the first time — use newsletter_send_campaign instead; pausing an active send — use newsletter_pause_campaign instead; sending a test copy — use newsletter_send_test instead.
Arguments: campaignId (required non-empty string) of a paused campaign from newsletter_list_campaigns.
Returns: { confirmed: true, started: true, campaignId, status, delivered: false, mailDeliveryAvailable: true, note? } once confirmed (note appears if requeue or fan-out needs send-log inspection), { confirmed: false, reason, delivered: false, mailDeliveryAvailable: true } if declined/expired/abandoned, or { delivered: false, mailDeliveryAvailable: false, note } if mail delivery is off.
Side effects: Opens a human confirmation card, transitions the paused campaign back to sending, and resumes batch delivery for remaining recipients; does not resend a finished campaign.
Fails when: NEWSLETTER_FORBIDDEN, NEWSLETTER_CAMPAIGN_NOT_FOUND, NEWSLETTER_CAMPAIGN_NOT_EDITABLE (campaign is not paused), NEWSLETTER_VALIDATION_FAILED, NEWSLETTER_STALE_CONFIRMATION (ToolInputError), or ToolInputError for missing campaignId, unmet launch-gate preconditions (NewsletterLaunchGateBlockedError), or unavailable confirmation channel.
Keywords: resume newsletter, continue paused campaign, restart email delivery. Examples: "Unpause this newsletter and finish sending it." "Resume the paused email campaign to the remaining subscribers."`,
    sideEffects: MUTATES_DURABLE_STATE, authorization: { permission: "admin.newsletter.campaign.send" },
    inputSchema: { type: "object", additionalProperties: false, required: ["campaignId"], properties: { campaignId: campaignIdSchema } },
  },
];

export const newsletterDeliveryDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map([
  // sendTestCampaign -> mailer.send (externally visible mail, provider dedup state).
  ["newsletter_send_test", MUTATES_DURABLE_STATE],
  // authorizeSend -> campaign/revision writes; freezeAudience -> snapshot/send/outbox writes; claimBatch -> mail.
  ["newsletter_send_campaign", MUTATES_DURABLE_STATE],
  // scheduleCampaign -> campaign/revision writes, authorizes a future mass send.
  ["newsletter_schedule_campaign", MUTATES_DURABLE_STATE],
  // resumeCampaign -> campaign write; claimBatch -> remaining mail.
  ["newsletter_resume_campaign", MUTATES_DURABLE_STATE],
]);

/** Returns an explicit refusal for non-delivering adapters before a card or write. @complexity O(1). */
function mailOffResult(deps: NewsletterDeliveryToolDeps) {
  const driver = deps.mailer.capabilities().driver;
  if (driver !== "console" && driver !== "memory") return null;
  return { delivered: false, mailDeliveryAvailable: false, note: deps.deliveryCopy.mailOff };
}

/** Reports committed launch state without claiming that downstream processing finished. @complexity O(1). */
function processingAttentionResult({ campaignId, status, deps }: { campaignId: string; status: string; deps: NewsletterDeliveryToolDeps }, _options = {}) {
  return { confirmed: true, started: true, campaignId, status, delivered: false, mailDeliveryAvailable: true, note: deps.deliveryCopy.processingAttention };
}

/** Publishes only fixed launch prerequisites, never provider errors or subscriber addresses. @complexity O(1). */
async function requireMassLaunchReady(deps: NewsletterDeliveryToolDeps): Promise<void> {
  const result = await evaluateLaunchGate({ deps: toNewsletterSendPipelineDeps(deps).launchGateDeps, workspaceId: deps.workspaceId, isTestSend: false });
  if (!result.met) throw new ToolInputError({ message: deps.deliveryCopy.launchGateBlocked(result.unmetPreconditions) });
}
type Prepared = { refusal: NonNullable<ReturnType<typeof mailOffResult>> } | { campaignId: string; existing: CampaignRecord; scheduledAt: string | null };
function createNewsletterCampaignPreparation(deps: NewsletterDeliveryToolDeps, toolId: string): Parameters<typeof deps.approvalToolHandler<Prepared>>[0]['prepare'] {
  return async ({ ctx }) => {
      const input = requireInputRecord({ input: ctx.input });
      const campaignId = requireString({ input: input, key: "campaignId" });
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: toolId === "newsletter_schedule_campaign" ? "admin.newsletter.campaign.schedule" : "admin.newsletter.campaign.send" }, { entityType: "newsletter_campaign" });
      const mailOff = mailOffResult(deps);
      if (mailOff) return { refusal: mailOff };
      await deps.newsletterReady;
      const existing = await deps.newsletterCampaignRepo.findById({ workspaceId: deps.workspaceId, id: campaignId });
      if (!existing) throw new NewsletterCampaignNotFoundError(`campaign ${campaignId} was not found`);
      const scheduledAt = toolId === "newsletter_schedule_campaign" ? requireString({ input: input, key: "scheduledAt" }) : null;
      if (scheduledAt !== null && !isValidScheduleTimestamp({ value: scheduledAt })) throw new NewsletterValidationError({ message: "scheduledAt must be a valid ISO date-time string with an explicit timezone", field: "scheduledAt", reason: "format" });
      return { campaignId, existing: structuredClone(existing), scheduledAt };
    };
}

function createNewsletterCampaignDescription(deps: NewsletterDeliveryToolDeps, toolId: string): Parameters<typeof deps.approvalToolHandler<Prepared>>[0]['describe'] {
  return ({ prepared }) => {
      let title = "Send this newsletter?";
      if (toolId === "newsletter_schedule_campaign") title = "Schedule this newsletter?";
      if (toolId === "newsletter_resume_campaign") title = "Resume this newsletter?";
      const spec = { toolId, errorCode: "NEWSLETTER", title,
        description: "This action can send email to real people. Only your confirmation can authorize it.", confirmLabel: "Confirm" };
      if ("refusal" in prepared) return { ...spec, details: [] };
      const { existing, campaignId, scheduledAt } = prepared;
      return { ...spec, details: [
        { label: "Subject", value: existing.subject }, { label: "Campaign", value: campaignId }, { label: "Subscriber list", value: existing.listId }, { label: "Status", value: existing.status },
        ...(scheduledAt === null ? [] : [{ label: "Scheduled date", value: scheduledAt }]),
      ] };
    };
}

function transitionConfirmedCampaign(deps: NewsletterDeliveryToolDeps, toolId: string, { ctx, campaignId, existing, scheduledAt }: Exclude<Prepared, { refusal: unknown }> & { ctx: Parameters<ToolHandler>[0] }) {
  return deps.newsletterCampaignRepo.transaction({ fn: async () => {
    const current = await deps.newsletterCampaignRepo.findById({ workspaceId: deps.workspaceId, id: campaignId });
    // Pipeline transitions do not always increment version; compare the complete snapshot as well.
    if (JSON.stringify(current) !== JSON.stringify(existing)) throw new ToolInputError({ message: "NEWSLETTER_STALE_CONFIRMATION: The campaign changed while the card was open. Review it and request a new confirmation." });
    if (ctx.signal.aborted) return { abandoned: true as const };
    if (scheduledAt !== null) return scheduleCampaign({ deps: { campaignRepo: deps.newsletterCampaignRepo, listRepo: deps.newsletterListRepo, clock: deps.clock, ids: deps.idGen }, input: { workspaceId: deps.workspaceId, id: campaignId, actorId: ctx.principal.id, scheduledAt } });
    if (toolId === "newsletter_resume_campaign") {
      await requireMassLaunchReady(deps);
      if (ctx.signal.aborted) return { abandoned: true as const };
      return resumeCampaign({ deps: toNewsletterSendPipelineDeps(deps), input: { workspaceId: deps.workspaceId, campaignId } });
    }
    return authorizeSend({ deps: toNewsletterSendPipelineDeps(deps), input: { workspaceId: deps.workspaceId, campaignId } });
  } });
}

async function fanOutNewsletterCampaign(deps: NewsletterDeliveryToolDeps, campaignId: string, campaign: CampaignRecord) {
  // The campaign status has committed, so a later fan-out failure must not imply no launch occurred.
  try {
    await freezeAudience({ deps: toNewsletterSendPipelineDeps(deps), input: { workspaceId: deps.workspaceId, campaignId, listId: campaign.listId } });
    await claimBatch({ deps: toNewsletterSendPipelineDeps(deps) });
    // An empty audience emits no batch event, so the subscriber cannot complete it for us.
    await completeIfDrained({ deps: toNewsletterSendPipelineDeps(deps), input: { workspaceId: deps.workspaceId, campaignId } });
  } catch (err) {
    const errorDiagnostic = describeErrorForLog({ err });
    deps.reportDeliveryFailure("[newsletter] delivery fan-out failed after launch; inspect the send log before retrying", errorDiagnostic);
    return processingAttentionResult({ campaignId, status: campaign.status, deps });
  }
  return { confirmed: true, started: true, campaignId, status: campaign.status, delivered: false, mailDeliveryAvailable: true };
}

function createNewsletterCampaignRun(deps: NewsletterDeliveryToolDeps, toolId: string): Parameters<typeof deps.approvalToolHandler<Prepared>>[0]['run'] {
  return async ({ ctx, prepared }) => {
      if ("refusal" in prepared) return prepared.refusal;
      const { campaignId, existing, scheduledAt } = prepared;
      // Authorization and mail configuration may change while the human reads the card.
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: toolId === "newsletter_schedule_campaign" ? "admin.newsletter.campaign.schedule" : "admin.newsletter.campaign.send" }, { entityType: "newsletter_campaign" });
      if (ctx.signal.aborted) return { confirmed: false, reason: "abandoned", delivered: false, mailDeliveryAvailable: true };
      const currentMailOff = mailOffResult(deps);
      if (currentMailOff) return currentMailOff;
      const transition = await transitionConfirmedCampaign(deps, toolId, { ctx, campaignId, existing, scheduledAt });
      if ("abandoned" in transition) return { confirmed: false, reason: "abandoned", delivered: false, mailDeliveryAvailable: true };
      const { campaign } = transition;
      if (scheduledAt !== null) return { confirmed: true, scheduled: true, campaignId, status: campaign.status, scheduledAt: campaign.scheduledAt, delivered: false, mailDeliveryAvailable: true, note: deps.deliveryCopy.scheduled };
      if ("requeueFailed" in transition && transition.requeueFailed) return processingAttentionResult({ campaignId, status: campaign.status, deps });
      return fanOutNewsletterCampaign(deps, campaignId, campaign);
    };
}

function createNewsletterCampaignHandler(deps: NewsletterDeliveryToolDeps, surfaces: AssistantSurfaceDeps, toolId: string): ToolHandler {
  return deps.approvalToolHandler<Prepared>({ surfaces, prepare: createNewsletterCampaignPreparation(deps, toolId), describe: createNewsletterCampaignDescription(deps, toolId), run: createNewsletterCampaignRun(deps, toolId) }, { ask: ({ prepared }) => !("refusal" in prepared),
      declined: ({ reason }) => ({ confirmed: false, reason, delivered: false, mailDeliveryAvailable: true }),
    });
}

type PreparedTest = { refusal: NonNullable<ReturnType<typeof mailOffResult>> } | { campaignId: string; subject: string; to: string };

async function requireTestSendPermission(deps: NewsletterDeliveryToolDeps, principalId: string): Promise<void> {
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId, permission: "admin.newsletter.campaign.send_test" }, { entityType: "newsletter_campaign" });
}

/** Resolves what the card shows; nothing is sent here. */
function createNewsletterTestPreparation(deps: NewsletterDeliveryToolDeps): Parameters<typeof deps.approvalToolHandler<PreparedTest>>[0]['prepare'] {
  return async ({ ctx }) => {
    const input = requireInputRecord({ input: ctx.input });
    await requireTestSendPermission(deps, ctx.principal.id);
    if (Object.keys(input).some((key) => key !== "campaignId")) throw new ToolInputError({ message: deps.deliveryCopy.ownerOnly });
    const campaignId = requireString({ input: input, key: "campaignId" });
    const mailOff = mailOffResult(deps);
    if (mailOff) return { refusal: mailOff };
    await deps.newsletterReady;
    const owner = await deps.userRepo.findByPrincipalId({ workspaceId: deps.workspaceId, principalId: await deps.ownerPrincipalId });
    if (!owner?.email?.trim()) throw new ToolInputError({ message: deps.deliveryCopy.ownerEmailMissing });
    const campaign = await deps.newsletterCampaignRepo.findById({ workspaceId: deps.workspaceId, id: campaignId });
    if (!campaign) throw new NewsletterCampaignNotFoundError(`campaign ${campaignId} was not found`);
    return { campaignId, subject: campaign.subject, to: owner.email };
  };
}

function describeNewsletterTest({ prepared }: { prepared: PreparedTest }): HumanConfirmSpec {
  const spec = { toolId: "newsletter_send_test", errorCode: "NEWSLETTER", confirmLabel: "Send test email" };
  if ("refusal" in prepared) return { ...spec, title: "Send a test newsletter email?", details: [] };
  return { ...spec, title: `Send a test email to ${prepared.to}?`,
    details: [{ label: "Subject", value: prepared.subject }, { label: "Campaign", value: prepared.campaignId }, { label: "To", value: prepared.to }] };
}

function createNewsletterTestRun(deps: NewsletterDeliveryToolDeps): Parameters<typeof deps.approvalToolHandler<PreparedTest>>[0]['run'] {
  return async ({ ctx, prepared }) => {
    if ("refusal" in prepared) return prepared.refusal;
    // Authorization and mail configuration may change while the human reads the card.
    await requireTestSendPermission(deps, ctx.principal.id);
    const currentMailOff = mailOffResult(deps);
    if (currentMailOff) return currentMailOff;
    ctx.signal.throwIfAborted();
    const { results } = await sendTestCampaign({ deps: toNewsletterSendPipelineDeps(deps), input: { workspaceId: deps.workspaceId, campaignId: prepared.campaignId, testAddresses: [prepared.to] } });
    // Provider error text can carry an email or endpoint; the caller receives only a fixed recovery note.
    if (results[0]?.outcome !== "sent") return { delivered: false, mailDeliveryAvailable: true, note: deps.deliveryCopy.testNotAccepted };
    return { delivered: true, mailDeliveryAvailable: true };
  };
}

function createNewsletterTestHandler(deps: NewsletterDeliveryToolDeps, surfaces: AssistantSurfaceDeps): ToolHandler {
  return deps.approvalToolHandler<PreparedTest>({ surfaces, prepare: createNewsletterTestPreparation(deps), describe: describeNewsletterTest, run: createNewsletterTestRun(deps) },
    { flag: "delivered", ask: ({ prepared }) => !("refusal" in prepared) });
}

/**
 * Builds handlers over existing services. Human consent is scoped to an unchanged campaign.
 * @param deps - Existing newsletter services and owner identity, bound at boot.
 * @param surfaces - Shared browser-only exchange store (a local store is useful for isolated callers).
 * @returns Four durable-write registrations; none supports a model-supplied confirmation flag.
 * @throws ToolInputError for permissions, missing configuration, invalid input or stale consent.
 * @complexity O(1) registration setup; launch uses the existing pipeline's audience cost.
 */
export function buildNewsletterDeliveryRegistrations(deps: NewsletterDeliveryToolDeps, surfaces: AssistantSurfaceDeps): ToolRegistration[] {
  const handlers: Record<string, ToolHandler> = {
    newsletter_send_test: createNewsletterTestHandler(deps, surfaces),
  };
  for (const toolId of ["newsletter_send_campaign", "newsletter_schedule_campaign", "newsletter_resume_campaign"]) {
    handlers[toolId] = createNewsletterCampaignHandler(deps, surfaces, toolId);
  }
  // authorizeSend's gate result is safe vocabulary; its generic message alone omits the reason.
  const guarded: Record<string, ToolHandler> = {};
  for (const [id, handler] of Object.entries(handlers)) guarded[id] = async (ctx, options = {}) => {
    try { return await handler(ctx, options); } catch (error) {
      if (error instanceof NewsletterLaunchGateBlockedError) throw new ToolInputError({ message: deps.deliveryCopy.launchGateBlocked(error.unmetPreconditions) });
      throw error;
    }
  };
  return buildDomainRegistrations({ metadata: toolMetadata, domain: "newsletter-delivery", catalogModule: "newsletter/delivery/tool-registrations.ts", catalog: indexCatalogById({ catalog: newsletterDeliveryAgentToolCatalog }), handlers: withModelFacingErrors({ handlers: guarded, rules: [forbiddenRule({ domainPrefix: "NEWSLETTER", error: ForbiddenError }), { error: NewsletterCampaignNotFoundError, code: "NEWSLETTER_CAMPAIGN_NOT_FOUND" }, { error: NewsletterCampaignNotEditableError, code: "NEWSLETTER_CAMPAIGN_NOT_EDITABLE" }, { error: NewsletterValidationError, code: "NEWSLETTER_VALIDATION_FAILED" }] }), derivedRisk: newsletterDeliveryDerivedRisk });
}

/** Registers delivery under its own key so it cannot replace the existing newsletter catalog. */
export function contributeNewsletterDeliveryTools(_optional: Record<string, never> = {}): ToolContributor<NewsletterDeliveryToolDeps, AssistantSurfaceDeps> {
  return { domain: "newsletter-delivery", build: buildNewsletterDeliveryRegistrations, risk: newsletterDeliveryDerivedRisk };
}
