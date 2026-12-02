/** Newsletter campaign, audience, subscription and delivery row contracts. */
import type { CreatorKind, ISODateTime, JsonObject, UUID } from "@jini-ai/core/primitives";

/**
 * Campaign lifecycle status persisted on the campaign row.
 * `sending`/`sent`/`paused`/`canceled`/`failed` are terminal-ish states the send pipeline drives;
 * editors only move draft↔scheduled. Once `sending` begins the audience is frozen (§audience snapshot).
 */
export type CampaignStatus =
  | "draft"
  | "scheduled"
  | "sending"
  | "sent"
  | "paused"
  | "canceled"
  | "failed";

/** Denormalized per-campaign delivery counters (rebuildable from `p_newsletter__sends`). */
export interface CampaignCounters extends JsonObject {
  recipients: number;
  delivered: number;
  failed: number;
  bounced: number;
  complained: number;
  unsubscribed: number;
}

/**
 * The REAL campaign row (state.spec.md §1) — the bespoke Drizzle table pair's shape
 * (ADR-PIPE-011 Decision §2). This is what `campaign-write-service.ts`'s chokepoint persists;
 * `CampaignFields` is the superseded ADR-034-draft shape, kept only for compile-compat.
 */
export interface CampaignRecord {
  id: UUID;
  workspaceId: UUID;
  status: CampaignStatus;
  subject: string;
  /** Editorial document persisted in the same-transaction revision JSON; absent on legacy drafts. */
  bodyJson?: Record<string, unknown>;
  preheader: string | null;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  listId: UUID;
  scheduledAt: ISODateTime | null;
  sendStartedAt: ISODateTime | null;
  audienceSnapshotId: UUID | null;
  counters: CampaignCounters;
  /** Optimistic-concurrency version (EC-06: a stale `expectedVersion` write is rejected). */
  version: number;
  createdByPrincipal: UUID;
  /** `"agent"` when created through an agent's tools, `"person"` otherwise (H4, 2026-11-24; the
   *  `created_by_kind` column). Recorded once at creation and never changed; absent reads as
   *  `"person"`, so an owner-made campaign is never paused by the agent switch by mistake. */
  createdByKind?: CreatorKind;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/** Append-only revision row (INV-01) — one per `saveCampaign`/`cancelCampaign`/`scheduleCampaign` write. */
export interface CampaignRevision {
  campaignId: UUID;
  workspaceId: UUID;
  seq: number;
  state: CampaignRecord;
  actorId: UUID;
  recordedAt: ISODateTime;
}

/* ------------------------------------------------------------------------------------------------
 * 2. Audience + delivery — core-mediated own-tables (ADR-023 `dataModule`, `p_newsletter__*`)
 * ------------------------------------------------------------------------------------------------
 * Relational, high-volume, per-recipient state that the ext-bag cannot carry. Every row is
 * composite-scoped on `(workspace_id, id)` (ADR-021 §4 / ADR-007). Rows here are what
 * `@jini-ai/db/data-modules` declares and core alone creates + writes (typed, ADR-023 §7).
 */

/** A named send audience. Small parent table; subscriptions FK to it. */
export interface NewsletterListRow {
  id: UUID;
  workspaceId: UUID;
  name: string;
  slug: string;
  /** True for the default "all subscribers" list seeded per workspace. */
  isDefault: boolean;
  /** REQ-08/09: the default list can never be archived (`NEWSLETTER_DEFAULT_LIST_PROTECTED`). */
  status: "active" | "archived";
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/** Per-subscriber-per-list subscription state. This is the newsletter-owned half of the edge. */
export type SubscriptionStatus =
  | "pending" // double opt-in requested, not yet confirmed
  | "subscribed"
  | "unsubscribed"
  | "bounced" // hard-bounce auto-suppression
  | "complained"; // spam-complaint auto-suppression

/**
 * A subscription row. `subscriberId` references a **Members-owned** subscriber principal
 * (composite `(workspace_id, subscriberId)`); Newsletter never owns the identity/email/consent —
 * see `SubscriberDirectoryPort` in `./ports.ts` and OPEN-1 (Members seam) in ADR-034.
 */
export interface SubscriptionRow {
  id: UUID;
  workspaceId: UUID;
  listId: UUID;
  /** FK into the Members-owned subscriber directory (seam — NOT designed here). */
  subscriberId: UUID;
  status: SubscriptionStatus;
  /** Source of the subscription for audit/consent provenance. */
  source: "import" | "signup_form" | "admin" | "api";
  /**
   * Snapshot of the Members consent-revision id in effect when this subscription last entered
   * `subscribed` (state.spec.md §5, REQ-14) — set ONLY by `confirmation.ts`'s
   * `consumeConfirmationToken`, never client-supplied. The unsubscribe-token derivation binds to
   * this value (INV-04): a token minted against a stale revision (e.g. before a re-subscribe under
   * a new consent grant) must fail closed, never silently unsubscribe the current grant.
   */
  consentRevisionIdAtSubscribe: string | null;
  subscribedAt: ISODateTime | null;
  unsubscribedAt: ISODateTime | null;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/**
 * Confirmation-token lifecycle row (OQ-03, mirrors `MagicLinkTokenRecord`'s shape) — REQ-11/12/13.
 * `consumedAt` once set is never cleared (state invariant, mirrors `member_magic_tokens`).
 */
export interface ConfirmationTokenRecord {
  id: UUID;
  workspaceId: UUID;
  subscriptionId: UUID;
  /** SHA-256 of the raw token; the raw token itself is never persisted. */
  tokenHash: string;
  purpose: "newsletter_subscription_confirm";
  createdAt: ISODateTime;
  expiresAt: ISODateTime;
  consumedAt: ISODateTime | null;
}

/**
 * A frozen recipient set captured when a campaign begins sending, so mid-send subscription
 * churn never double-sends or skips (audience freeze). One snapshot per send attempt.
 */
export interface AudienceSnapshotRow {
  id: UUID;
  workspaceId: UUID;
  campaignId: UUID;
  listId: UUID;
  recipientCount: number;
  createdAt: ISODateTime;
}

/** Per-recipient delivery lifecycle. */
export type SendStatus =
  | "pending"
  | "sent"
  | "delivered"
  | "failed"
  | "bounced"
  | "complained";

/**
 * One row per (campaign, subscriber) delivery attempt — the outbox-driven send ledger and the
 * source of truth for counters. `idempotencyKey` makes outbox retries safe (ADR-009 idempotent
 * handlers): a redelivery re-uses the same key so the MailerPort/provider never double-sends.
 */
export interface SendRow {
  id: UUID;
  workspaceId: UUID;
  campaignId: UUID;
  audienceSnapshotId: UUID;
  subscriberId: UUID;
  /** Frozen at snapshot time from the Members directory — the address actually sent to. */
  recipientEmail: string;
  status: SendStatus;
  attempts: number;
  /** Stable per-recipient idempotency token, also forwarded to the provider adapter. */
  idempotencyKey: string;
  /** Provider message id once accepted (for bounce/complaint correlation). */
  providerMessageId: string | null;
  lastError: string | null;
  nextAttemptAt: ISODateTime | null;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}
