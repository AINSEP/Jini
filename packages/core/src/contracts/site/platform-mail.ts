import type { OriginRegistryPort } from "../server/verified-origin/index.js";
import type { FormDefinitionRepoPort } from "./cms-forms.js";
import type { AuthorizeFn } from "../events.js";
import type { EmailAddress, MailerFeedbackEvent, MailSuppressionScope, MailProviderConfigurationReport, PositionalMailer as MailerPort } from "../mail.js";

/**
 * @file The record and port types of the mail activity ledger and the suppression admin list, as
 * the activity operations consume them. Types only: a host's SQL repos implement these ports.
 *
 * Shared declaration owner for Platform mail activity, suppressions, feedback and sender identity.
 * Platform retains the runtime vocabulary arrays and existing public type exports.
 * The rest of that entry's types live in `../mail.js`.
 */

/**
 * The closed vocabularies of a mail activity ledger's derived columns: what happened to a
 * send (`outcome`) and which owner sent it (`use`). The runtime arrays the activity operation
 * validates caller input against stay with the operation; a SQL repo only needs their types.
 */
export type MailActivityOutcome = "accepted" | "delivered" | "bounced" | "complained" | "suppressed" | "deferred" | "failed" | "unknown" | "captured";
export type MailActivityUse = "sign_in" | "newsletter_confirmation" | "form_notification" | "newsletter" | "test" | "unknown";

export interface MailActivityRecord {
  cursorKey: string;
  originalRecipient?: string;
  deliveryMode?: "redirect" | "capture";
  idempotencyKey: string;
  recipient: string;
  lane: "transactional" | "bulk";
  providerId: string;
  use: MailActivityUse;
  outcome: MailActivityOutcome;
  providerMessageId: string | null;
  errorCode: string | null;
  message: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MailFeedbackRecord {
  kind: "delivered" | "bounced" | "complained";
  hardBounce: boolean;
  providerId: string;
  occurredAt: string;
  receivedAt: string;
}

/** Keyset position: rows at or before `createdAt`, skipping the `skip` already returned at exactly that time. */
export interface MailActivityPosition {
  createdAt: string;
  key: string;
}

export interface MailActivityFilter {
  outcome?: MailActivityOutcome;
  use?: MailActivityUse;
  /** Exact address, compared lowercased as the ledger stores it. */
  recipient?: string;
}

export interface MailActivityRepo {
  list(required: { workspaceId: string; limit: number }, optional?: MailActivityFilter & { before?: MailActivityPosition }): Promise<MailActivityRecord[]>;
  get(required: { workspaceId: string; idempotencyKey: string; recipient: string }): Promise<{ record: MailActivityRecord; feedback: MailFeedbackRecord[] } | null>;
}

export type MailSuppressionReason = "bounced" | "complained" | "manual";

export interface MailSuppressionEntry {
  address: string;
  scope: MailSuppressionScope;
  reason: MailSuppressionReason;
  createdAt: string;
  revision: string;
}

export interface MailSuppressionRemoval {
  id: string;
  address: string;
  scope: MailSuppressionScope;
  suppressionReason: MailSuppressionReason;
  suppressedAt: string;
  removalReason: string;
  removedBy: string;
  removedAt: string;
}

export interface MailSuppressionListFilter {
  /** Substring of the address, matched lowercased; `%` and `_` are literal. */
  search?: string;
  scope?: MailSuppressionScope;
  reason?: MailSuppressionReason;
  before?: { createdAt: string; key: string };
}

export interface MailSuppressionAdminRepo {
  list(required: { workspaceId: string; limit: number }, optional?: MailSuppressionListFilter): Promise<MailSuppressionEntry[]>;
  find(required: { workspaceId: string; address: string; scope: MailSuppressionScope }): Promise<MailSuppressionEntry | null>;
  /** Deletes the suppression and records the removal atomically; `null` when it was not suppressed. */
  remove(required: { workspaceId: string; address: string; scope: MailSuppressionScope; removalReason: string; removedBy: string; revision: string }): Promise<MailSuppressionRemoval | null>;
  /** The newest verified webhook event for a provider; only verified events are ever recorded. */
  lastFeedbackEvent(required: { workspaceId: string; providerId: string }): Promise<{ kind: "delivered" | "bounced" | "complained"; receivedAt: string } | null>;
}

/** The ids the host grants the three roles of the mail operations; the operations never spell one. */
export interface MailPermissionIds {
  /** Full recipient details of the send history, and reading the suppression list. */
  activityRead: string;
  /** The host's status permission: the masked tier of the history. */
  status: string;
  /** Removing an address from the do-not-send list (a holder must also be the owner). */
  suppressionsManage: string;
}

export interface MailActivityDeps {
  workspaceId: string;
  authorize: AuthorizeFn;
  permissions: MailPermissionIds;
  /** Absent in hermetic roots: every read refuses with {@link MailActivityUnavailableError}. */
  mailActivity?: MailActivityRepo;
}

export interface MailSuppressionDeps {
  workspaceId: string;
  authorize: AuthorizeFn;
  permissions: MailPermissionIds;
  ownerPrincipalId?: Promise<string>;
  /** Absent in hermetic roots: every call refuses with {@link MailSuppressionsUnavailableError}. */
  mailSuppressionAdmin?: MailSuppressionAdminRepo;
}

export interface MailFeedbackInboxPort {
  /**
   * Insert-if-absent on (providerId, eventId). `duplicate` means this event was already applied
   * (completed); `inserted` means it must be applied now: either new, or recorded earlier but never
   * completed (the earlier attempt failed or stopped part-way).
   */
  record(required: { providerId: string; event: MailerFeedbackEvent & { eventId: string; recipient: string } }): Promise<"inserted" | "duplicate">;
  /** Marks (providerId, eventId) applied; later `record` calls for it return `duplicate`. */
  complete(required: { providerId: string; eventId: string }): Promise<void>;
}

/** The site's saved sender, either part possibly absent. */
export interface ConfiguredMailSender {
  email?: string;
  name?: string;
}

/** Resolves the `From` for one system email. */
export interface MailSenderIdentityPort {
  /**
   * @param required.fallback The caller's placeholder sender; its `name` also fills in a missing
   *   configured display name.
   * @throws SenderIdentityNotConfiguredError when a delivering mailer is active but the site has
   *   no sender address configured (see `@jini-ai/platform/mail`'s `sender-identity.ts` header).
   */
  resolve(required: { workspaceId: string; fallback: EmailAddress }, optional?: Record<string, never>): Promise<EmailAddress>;
}

// --- feedback-webhook setup wire (`GET .../system/mail-feedback`) -------------------------------
// One type-only owner: the server builds it (`@jini-ai/platform/mail/feedback-setup`) and the admin
// Email screen reads it (`@jini-ai/admin/screens/email`).

export interface MailWebhookSecretSlot {
  label: string;
  configured: boolean;
  updatedAt: string | null;
}

export interface MailFeedbackProviderSetup {
  providerId: string;
  label: string;
  lanes: readonly ("transactional" | "bulk")[];
  supported: boolean;
  /** `/hooks/mail/<providerId>` (`server/inbound/public-http/routes/mail-feedback.ts`). */
  webhookPath: string;
  /** Absolute, from the site's verified origin; null while the origin is unverified. */
  webhookUrl: string | null;
  signingSecret: { current: MailWebhookSecretSlot; previous: MailWebhookSecretSlot } | null;
  lastVerifiedEvent: { kind: "delivered" | "bounced" | "complained"; receivedAt: string } | null;
  state: "unsupported" | "secret_missing" | "no_events_yet" | "receiving";
}

export interface MailFeedbackSetupReport {
  /** False when this root cannot describe its providers; `providers` is then empty. */
  available: boolean;
  providers: MailFeedbackProviderSetup[];
}

// --- Newsletter launch gate wire ------------------------------------------------------------------
// One vocabulary for the gate's evaluator (`@jini-ai/user-management/newsletter`) and the mail
// readiness report that reads it back (`@jini-ai/platform/mail/use-readiness`).

/** The Newsletter launch gate's precondition codes, in its fixed (a)->(d) check order. */
export type MailLaunchGatePrecondition =
  | "sending_enabled_false"
  | "consent_capability_unbound"
  | "origin_not_verified"
  | "mailer_adapter_not_production";

export interface MailLaunchGateResult {
  met: boolean;
  /** Fixed (a)->(d) order; the `NEWSLETTER_LAUNCH_GATE_BLOCKED` refusal's `unmetPreconditions`. */
  unmetPreconditions: readonly MailLaunchGatePrecondition[];
}

/** Explicit provider selection: `check` validates without sending, `select` writes both lanes. */
export interface MailProviderControl {
  check(required: { id: string }): Promise<{ ok: true; label: string } | { ok: false; reason: string }>;
  select(required: { id: string; principalId: string; expectedRevisionSeq?: number }): Promise<void>;
  /** Exact addressed setting value and revision, read before an access approval. */
  readSelection?(): Promise<{ setting: MailProviderConfigurationReport["setting"]; revisionSeq: number }>;
  /** The safe configuration DTO for every installed provider. Absent in older roots. */
  describe?(): Promise<MailProviderConfigurationReport>;
  /** Drops cached provider mailers and status so the next send and status read start fresh. */
  invalidate?(): void;
}

export interface MailFeedbackSetupDeps<TCredentialRepo = unknown> {
  workspaceId: string;
  mailProviderControl?: Pick<MailProviderControl, "describe">;
  /** The host's credential store, handed back to {@link MailFeedbackSetupDeps.listCustomCredentials}. */
  customCredentialSetRepo?: TCredentialRepo;
  originRegistry?: Pick<OriginRegistryPort, "canonicalOrigin">;
  mailSuppressionAdmin?: Pick<MailSuppressionAdminRepo, "lastFeedbackEvent">;
  /** Host: safe summaries (label + update time, never a secret) of the saved credentials. */
  listCustomCredentials(deps: { repo: TCredentialRepo }, input: { workspaceId: string }): Promise<readonly { label: string; updatedAt: string }[]>;
  /** Host: the persisted current/previous signing-secret labels for a provider (product-prefixed). */
  mailWebhookSecretLabels(required: { providerLabel: string }): readonly [string, string];
}

/** Shared inputs for the injected mail visibility operations and their tool adapters. */
export interface MailActivityQuery {
  limit: number;
  before?: MailActivityPosition;
  filter: MailActivityFilter;
}
export interface MailSuppressionQuery {
  limit: number;
  before?: MailActivityPosition;
  filter: { search?: string; scope?: MailSuppressionScope; reason?: MailSuppressionReason };
}
export interface MailSuppressionRemovalInput {
  address: string;
  scope: MailSuppressionScope;
  reason: string;
}
export interface MailSuppressionRemovalPlan extends MailSuppressionRemovalInput {
  suppressionReason: MailSuppressionReason;
  suppressedAt: string;
  revision: string;
  /** What removal does and does not mean, shown before the person confirms. */
  warnings: string[];
}
export interface MailUseLaunchGateDeps {
  isSendingEnabled(workspaceId: string): Promise<boolean>;
  /** `null` = unbound; the host gate checks presence only. */
  consentCapability: unknown;
  originRegistry: OriginRegistryPort;
  mailer: MailerPort;
}
export interface MailUseReadinessDeps {
  workspaceId: string;
  mailer: MailerPort;
  mailSenderIdentity?: MailSenderIdentityPort;
  mailLaneReady?: (required: { lane: "transactional" | "bulk" }) => Promise<boolean>;
  /** The live gate's probe; absent, gated rows report `purpose_gate_unavailable` as unknown. */
  mailPurposeGate?: MailPurposeGateProbe;
  formDefinitionRepo?: Pick<FormDefinitionRepoPort, "list">;
  /** Present only when Newsletter is installed; absent, its two rows are omitted. */
  newsletterLaunchGate?: MailUseLaunchGateDeps;
  /** Host: Newsletter's launch gate evaluator (the one its send path runs); absent, Newsletter's rows are `newsletter_gate_unavailable` unknown. */
  evaluateNewsletterLaunchGate?(required: { deps: MailUseLaunchGateDeps; workspaceId: string; isTestSend: boolean }): Promise<Pick<MailLaunchGateResult, "unmetPreconditions">>;
  mailActivity?: Pick<MailActivityRepo, "list">;
  nowIso?: () => string;
}
export type MailUseReadinessHostDeps = Omit<MailUseReadinessDeps, "newsletterLaunchGate"> & {
  originRegistry?: MailUseLaunchGateDeps["originRegistry"];
  newsletterCampaignRepo?: unknown;
  membersConsentCapability?: MailUseLaunchGateDeps["consentCapability"];
  newsletterSendingEnabled?: MailUseLaunchGateDeps["isSendingEnabled"];
};
export type MailPurposeGateProbe = (required: { capabilityName: string; lane: "interactive" | "notification" }) => Promise<boolean>;
