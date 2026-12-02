/** @agent-note Types only. The runtime parts come from the host; this area usually from `@jini-ai/platform`. */

import type { ISODateTime, UUID } from "../primitives/index.js";
// One shared mail shape avoids consumer-local contracts drifting between single/batch delivery.


export interface OutboundEmail {
  // Transport fully rendered, serializable content, never templates, live streams or file handles.
  
  workspaceId: UUID;
  to: EmailAddress;
  from: EmailAddress;
  replyTo?: EmailAddress;
  subject: string;
  
  /** At least one of html/text must be supplied; the transport does not render missing content. */
  html?: string | undefined;
  
  /** A plain-text alternative improves accessibility and deliverability. */
  text?: string | undefined;
  
  /** Allows caller-owned List-Unsubscribe and RFC 8058 one-click headers without provider coupling. */
  headers?: Readonly<Record<string, string>>;
  
  /** Additive/optional for existing consumers; content is base64 so no live stream/path crosses the ABI. */
  attachments?: readonly EmailAttachment[];
}

export interface EmailAddress {
  email: string;
  name?: string;
}

export interface EmailAttachment {
  filename: string;
  contentType: string;
  contentBase64: string;
}

export interface MailerSendOptions {
  
  /** Redelivery must reuse this identity; generating a new key defeats outbox deduplication. */
  idempotencyKey: string;
  
  /** Scope suppression and send dedup to the same delivery boundary. */
  workspaceId: UUID;
  
  /** Preserve provenance so delivery feedback can be attributed to the originating campaign/module. */
  sourceContext: { module: string; ref?: string };
  timeoutMs?: number;
  purpose?: "transactional" | "bulk" | `feature:${string}`;
  
  /** Keep interaction separate from notification readiness: a shared transactional purpose cannot
   * distinguish them. Unmapped/absent lanes resolve to notification rather than opening the
   * interactive bypass; the caller-facing facade applies that fail-closed allowlist. */
  lane?: "interactive" | "notification";

  /** Configuration facts approved by the caller, rechecked immediately before delivery. */
  mailTestApproval?: MailTestApproval;
}

/** Serializable outcomes cross the adapter ABI; live thrown objects cannot be carried as results. */
export type MailerSendResult =
  | { ok: true; providerMessageId: string; acceptedAt: ISODateTime }
  | {
      ok: false; retryable: boolean; errorCode: string; message: string;
      /** The provider may have accepted the message (timeout after submit, crash mid-send): never
       * auto-retry under a new identity; the send ledger records the outcome as `unknown`. */
      unknown?: boolean;
      /** Rate-limit hint (provider 429 or the local token bucket); absent means "caller's backoff". */
      retryAfterMs?: number;
    };

export interface MailerCapabilities {
  
  driver: string;
  
  supportsIdempotencyKey: boolean;
  
  supportsWebhookFeedback: boolean;
  
  /** A limit of one means sequential send fallback, not an optional batch method consumers branch on. */
  maxBatchSize: number;
  
  /** Required attachments must be refused when unsupported, never dropped while reporting success. */
  supportsAttachments: boolean;
}

export interface MailerFeedbackEvent {
  // Normalized feedback retains sourceContext for module filtering; global suppression consumers
  // must still observe every bounce/complaint rather than only their own campaign's events.
  workspaceId: UUID;
  providerMessageId: string;
  sourceContext: { module: string; ref?: string };
  kind: "delivered" | "bounced" | "complained";
  /** Provider event id: the inbox dedups replays on (providerId, eventId). Optional for v1 parsers. */
  eventId?: string;
  /** Lower-cased recipient address; suppression needs it, provider message ids alone cannot key it. */
  recipient?: string;
  
  hardBounce: boolean;
  occurredAt: ISODateTime;
}

/** Required delivery identity/provenance belongs in the first argument of every send. */
export type MailerDelivery = Pick<MailerSendOptions, "idempotencyKey" | "workspaceId" | "sourceContext">;
export type MailerOptional = Omit<MailerSendOptions, keyof MailerDelivery>;
export type MailerSendRequired = MailerDelivery & { message: OutboundEmail };
export type MailerBatchRequired = MailerDelivery & { messages: readonly OutboundEmail[] };

/** Persisted test-mode shape; capture availability is decided separately by the delivery wrapper. */
export type MailTestModeSetting = { mode: "off" } | { mode: "redirect"; to: string } | { mode: "capture" };

/** Preserve field order when constructing/comparing approvals: approval bytes are caller-owned. */
export interface MailTestApproval {
  providerId: string | null;
  driver: string;
  from: OutboundEmail["from"];
  mode: MailTestModeSetting["mode"];
  effectiveRecipient: string;
}

export type * from './mail/ports.js';
export type * from './mail/engine-contracts.js';
export type * from './mail/adapter-module.js';
export type * from './mail/provider.js';

/** Plugin modules keep a positional ABI; hosts adapt their guarded ports explicitly. */
export interface PositionalMailer {
  capabilities(): MailerCapabilities;
  send(message: OutboundEmail, options: MailerSendOptions): Promise<MailerSendResult>;
  sendBatch(messages: readonly OutboundEmail[], options: MailerSendOptions): Promise<readonly MailerSendResult[]>;
}
/** @agent-note The host supplies its guarded HTTP client through the plugin ABI adapter. */
export interface PluginMailHttpClient {
  send(request: import("../primitives/http.js").HttpRequest, optional?: { redirect?: import("../primitives/http.js").RequestRedirect }): Promise<import("../primitives/http.js").HttpResponse>;
}

export * from "./mail/email-sender.js";
export type * from "./mail/smtp-payload.js";

// --- captured test emails: the owner's reviewed "clear all" --------------------------------

/** Owner-only grant to delete this workspace's captured test emails (test/capture mode's sink). */
export const MAIL_CAPTURE_CLEAR_PERMISSION = "mail.capture.clear";
/** Body of a captured-mail clear: without `confirmed: true` it only previews; a confirm carries the previewed `revision`. */
export interface MailCaptureClearRequest { confirmed?: boolean; revision?: string }
/** What a clear would delete, as the owner reviews it: how many, and the newest one's time (`null` when none). */
export interface MailCaptureClearPlan { count: number; newestAt: string | null }
/** The preview: nothing is deleted; `revision` names the exact reviewed set of captures and is what a confirm must carry. */
export interface MailCaptureClearPreview { cleared: false; confirmationRequired: true; plan: MailCaptureClearPlan; revision: string }
/** The confirmed clear: `deleted` counts the reviewed captures removed (captures that arrived after review are kept). */
export interface MailCaptureClearResult { cleared: true; deleted: number }
/** Either answer of the captured-mail clear. */
export type MailCaptureClearAnswer = MailCaptureClearPreview | MailCaptureClearResult;

/** Reviewed capture set and the confirmed clear bound to exactly that set. */
export interface MailCaptureClearBinding {
  plan: MailCaptureClearPlan;
  revision: string;
  clear: () => Promise<MailCaptureClearResult>;
}
