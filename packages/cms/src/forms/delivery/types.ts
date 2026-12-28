/**
 * @file Shared vocabulary for durable form-submission delivery: bindings, the frozen job payload,
 * the adapter result, the safe error codes and the persistence port the planner writes through.
 * Kept free of behaviour so hosts and adapter ABIs can import the shapes without pulling logic.
 */
import type { OutboundEmail } from "@jini-ai/core/contracts/mail";
import type { DomainEvent } from "@jini-ai/core/contracts/events";
import type { FormDeliveryBinding, FormDeliveryErrorCode } from "@jini-ai/core/contracts/site/cms-forms";
export type { FormDeliveryBinding, FormDeliveryErrorCode } from "@jini-ai/core/contracts/site/cms-forms";

/** Outbox event name of one child delivery job (one per selected binding per submission). */
export const FORM_DELIVERY_EVENT = "form.submission.delivery";
export const FORM_EMAIL_DELIVERY_EVENT = "form.email.deliver";

/** One field as a destination sees it. `name` is the stable field id that keys `answers`;
 * `label`/`type` are optional so adapters written before them keep working. */
export interface FormDeliveryField {
  readonly name: string;
  readonly required: boolean;
  readonly maxLength?: number;
  readonly multiple?: true;
  readonly label?: string;
  readonly options?: readonly { readonly value: string; readonly label: string }[];
  readonly type?: string;
}
export interface FormDeliveryForm {
  readonly slug: string;
  readonly fields: readonly FormDeliveryField[];
}
/** The submission as delivered. The source IP is deliberately absent: destinations get answers only. */
export interface FormDeliverySubmission {
  readonly id: string;
  readonly answers: Readonly<Record<string, unknown>>;
  readonly submittedAt: string;
}
export interface FormDeliverySnapshot {
  readonly form: FormDeliveryForm;
  readonly submission: FormDeliverySubmission;
}

/** Hydrated adapter input; also the legacy stored payload, retained for queued jobs. */
export interface FormDeliveryJob {
  readonly binding: FormDeliveryBinding;
  readonly snapshot: FormDeliverySnapshot;
  /** Stable per (submissionId, bindingId); identical on every retry so destinations can dedupe. */
  readonly idempotencyKey: string;
}

/** New child jobs retain metadata and identity only; answers remain owned by the source row. */
export interface FormDeliveryReferenceJob {
  readonly binding: FormDeliveryBinding;
  readonly form: FormDeliveryForm;
  readonly submissionRef: { readonly submissionId: string; readonly formId: string };
  readonly idempotencyKey: string;
}
export type FormDeliveryQueuedJob = FormDeliveryReferenceJob | FormDeliveryJob;

/** One scoped source lookup per referenced attempt; null means delivery must stop permanently. */
export type FormDeliverySubmissionReader = (required: {
  workspaceId: string; submissionId: string; formId: string;
}) => Promise<FormDeliverySubmission | null>;

/** The form owns the email job. The outbox stores a frozen, send-safe message until retention or purge. */
export interface FrozenFormEmailJob {
  readonly binding: { readonly bindingId: string; readonly adapterId: "email" };
  readonly submissionRef: FormDeliveryReferenceJob["submissionRef"];
  readonly idempotencyKey: string;
  readonly templateId: string;
  readonly templateVersion: string;
  /** Purging the submission removes the rendered content and all addresses. */
  readonly message: Omit<OutboundEmail, "workspaceId" | "attachments" | "headers"> | null;
}

export type FormDeliveryPlanJob = FormDeliveryQueuedJob | FrozenFormEmailJob;

/** The one plan recorded per (workspace, submission), even when no binding matched. */
export interface FormDeliveryPlan {
  readonly workspaceId: string;
  readonly submissionId: string;
  readonly formId: string;
  /** Child outbox events; their ids are generated here and never regenerated. */
  readonly jobs: readonly DomainEvent<FormDeliveryPlanJob>[];
}

/** What a push adapter may return. `void` (legacy adapters) means success. */
export type FormDeliveryResult =
  | { readonly ok: true; readonly reference?: string }
  | {
      readonly ok: false;
      readonly error: {
        readonly code: FormDeliveryErrorCode;
        readonly retryable: boolean;
        readonly retryAfterMs?: number;
        /** `not-applied`: nothing was written. `unknown`: the write may have landed; a retry relies on the idempotency key. */
        readonly outcome?: "not-applied" | "unknown";
      };
    };

/** Host persistence for plans. */
export interface FormDeliveryPlanPort {
  /** Returns the stored plan for (workspaceId, submissionId), or runs `build` and stores its plan
   * together with ALL its child jobs in one transaction. Concurrent callers must be serialized. */
  once(
    required: { workspaceId: string; submissionId: string; build: () => Promise<FormDeliveryPlan> },
    optional?: Record<string, never>,
  ): Promise<FormDeliveryPlan>;
}
